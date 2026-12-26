const MAX_PDF_PAGES = 20;
const MAX_OCR_IMAGE_EDGE = 2200;

const MENU_WORDS = [
  "Aloo", "Bhaji", "Bhindi", "Biryani", "Butter", "Chana", "Chhola", "Curry",
  "Gajar", "Gatta", "Gobhi", "Handi", "Jeera", "Kadai", "Kaju", "Khoya",
  "Kofta", "Lababdar", "Malai", "Masala", "Matar", "Matter", "Mushroom",
  "Paneer", "Papad", "Palak", "Pyaj", "Rajma", "Sev", "Shahi", "Shimla",
  "Special", "Tamatar", "Tikka", "Vegetables",
];

function prepareImageForOcr(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const scale = Math.min(3, MAX_OCR_IMAGE_EDGE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Unable to prepare this image for text recognition");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);

  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const histogram = new Uint32Array(256);
  let brightnessTotal = 0;
  for (let index = 0; index < image.data.length; index += 4) {
    const brightness = Math.round(
      image.data[index] * 0.299 + image.data[index + 1] * 0.587 + image.data[index + 2] * 0.114
    );
    histogram[brightness] += 1;
    brightnessTotal += brightness;
  }

  const pixelCount = canvas.width * canvas.height;
  function percentile(target: number): number {
    const threshold = pixelCount * target;
    let count = 0;
    for (let value = 0; value < histogram.length; value += 1) {
      count += histogram[value];
      if (count >= threshold) return value;
    }
    return histogram.length - 1;
  }

  const low = percentile(0.02);
  const high = percentile(0.98);
  const invert = brightnessTotal / pixelCount < 128;
  const contrast = Math.max(1, high - low);
  for (let index = 0; index < image.data.length; index += 4) {
    const brightness = image.data[index] * 0.299
      + image.data[index + 1] * 0.587
      + image.data[index + 2] * 0.114;
    const stretched = Math.max(0, Math.min(255, Math.round(((brightness - low) * 255) / contrast)));
    const value = invert ? 255 - stretched : stretched;
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

async function createOcrWorker(onProgress: (message: string, progress: number) => void, vocabulary: string[] = []) {
  const { createWorker, PSM } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, {
    logger: ({ status, progress }) => onProgress(status, progress),
  });
  const words = [...new Set([
    ...MENU_WORDS,
    ...vocabulary.flatMap((name) => name.split(/\s+/)),
  ].map((word) => word.replace(/[^a-z]/gi, "")).filter((word) => word.length >= 3))];
  await worker.writeText("menu-words.txt", words.join("\n"));
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.SINGLE_COLUMN,
    preserve_interword_spaces: "1",
    user_words_file: "menu-words.txt",
  });
  return worker;
}

export async function readMenuFile(
  file: File,
  onProgress: (message: string, progress: number) => void,
  vocabulary: string[] = []
): Promise<string> {
  let worker: Awaited<ReturnType<typeof createOcrWorker>> | null = null;

  try {
    if (file.type !== "application/pdf") {
      onProgress("Enhancing menu photo", 0);
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = prepareImageForOcr(bitmap, bitmap.width, bitmap.height);
        try {
          worker = await createOcrWorker(onProgress, vocabulary);
          const { data } = await worker.recognize(canvas);
          return data.text;
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      } finally {
        bitmap.close();
      }
    }

    const [{ getDocument, GlobalWorkerOptions }, { default: pdfWorkerUrl }] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]);
    GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    const pdf = await getDocument({ data: await file.arrayBuffer() }).promise;
    try {
      if (pdf.numPages > MAX_PDF_PAGES) {
        throw new Error(`PDFs can have up to ${MAX_PDF_PAGES} pages. Split this menu into smaller files and try again.`);
      }

      const pages: string[] = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        onProgress(`Reading PDF page ${pageNumber} of ${pdf.numPages}`, (pageNumber - 1) / pdf.numPages);
        const page = await pdf.getPage(pageNumber);
        const textContent = await page.getTextContent();
        const textItems = textContent.items
          .filter((item) => "str" in item && item.str.trim())
          .sort((left, right) => {
            if (!("str" in left) || !("str" in right)) return 0;
            return right.transform[5] - left.transform[5] || left.transform[4] - right.transform[4];
          });
        const textLines: { y: number; parts: string[] }[] = [];
        for (const item of textItems) {
          if (!("str" in item)) continue;
          const y = item.transform[5];
          let line = textLines[textLines.length - 1];
          if (!line || Math.abs(line.y - y) > 2) {
            line = { y, parts: [] };
            textLines.push(line);
          }
          line.parts.push(item.str);
        }
        const pageText = textLines.map((line) => line.parts.join(" ")).join("\n");

        if (pageText.trim().length >= 20) {
          pages.push(pageText);
          onProgress(`Read PDF page ${pageNumber} of ${pdf.numPages}`, pageNumber / pdf.numPages);
        } else {
          worker ??= await createOcrWorker((message, progress) => {
            onProgress(`Page ${pageNumber}: ${message}`, ((pageNumber - 1) + progress) / pdf.numPages);
          }, vocabulary);
          const viewport = page.getViewport({ scale: 2 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Unable to prepare a PDF page for text recognition");
          await page.render({ canvasContext: context, viewport }).promise;
          const enhanced = prepareImageForOcr(canvas, canvas.width, canvas.height);
          try {
            const { data } = await worker.recognize(enhanced);
            pages.push(data.text);
            onProgress(`Read PDF page ${pageNumber} of ${pdf.numPages}`, pageNumber / pdf.numPages);
          } finally {
            enhanced.width = 0;
            enhanced.height = 0;
            canvas.width = 0;
            canvas.height = 0;
          }
        }
      }
      return pages.join("\n");
    } finally {
      await pdf.destroy();
    }
  } finally {
    if (worker) await worker.terminate();
  }
}
