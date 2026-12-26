const MAX_PDF_PAGES = 20;

async function createOcrWorker(onProgress: (message: string, progress: number) => void) {
  const { createWorker } = await import("tesseract.js");
  return createWorker("eng", 1, {
    logger: ({ status, progress }) => onProgress(status, progress),
  });
}

export async function readMenuFile(
  file: File,
  onProgress: (message: string, progress: number) => void
): Promise<string> {
  let worker: Awaited<ReturnType<typeof createOcrWorker>> | null = null;

  try {
    if (file.type !== "application/pdf") {
      worker = await createOcrWorker(onProgress);
      const { data } = await worker.recognize(file);
      return data.text;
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
          });
          const viewport = page.getViewport({ scale: 2 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Unable to prepare a PDF page for text recognition");
          await page.render({ canvasContext: context, viewport }).promise;
          const { data } = await worker.recognize(canvas);
          pages.push(data.text);
          onProgress(`Read PDF page ${pageNumber} of ${pdf.numPages}`, pageNumber / pdf.numPages);
          canvas.width = 0;
          canvas.height = 0;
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
