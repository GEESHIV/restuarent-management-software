import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { enableAlertSound, playAlertSound } from "@/lib/alertSound";
import { useAuth } from "@/lib/auth";

export function useRealtimeAlerts(events: { id: string; message: string }[], loading: boolean) {
  const { notify } = useToast();
  const { staff, restaurant } = useAuth();
  const seenIds = useRef<Set<string> | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const preferenceKey = `restaurant-alert-sound:${restaurant?.id ?? "default"}:${staff?.user_id ?? "anonymous"}`;

  useEffect(() => {
    let enabled = false;
    try {
      enabled = localStorage.getItem(preferenceKey) === "true";
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to load sound preference", "error");
    }
    setSoundEnabled(enabled);
    if (enabled) {
      void enableAlertSound().catch((error) => {
        notify(error instanceof Error ? error.message : "Unable to restore sound", "error");
      });
    }
  }, [notify, preferenceKey]);

  useEffect(() => {
    if (!soundEnabled) return;
    const resumeSound = () => {
      void enableAlertSound().catch((error) => {
        notify(error instanceof Error ? error.message : "Unable to resume sound", "error");
      });
    };
    window.addEventListener("pointerdown", resumeSound, { once: true });
    window.addEventListener("keydown", resumeSound, { once: true });
    return () => {
      window.removeEventListener("pointerdown", resumeSound);
      window.removeEventListener("keydown", resumeSound);
    };
  }, [notify, soundEnabled]);

  useEffect(() => {
    if (loading) {
      seenIds.current = null;
      return;
    }

    const currentIds = new Set(events.map((event) => event.id));
    if (seenIds.current === null) {
      seenIds.current = currentIds;
      return;
    }

    const newEvents = events.filter((event) => !seenIds.current?.has(event.id));
    seenIds.current = currentIds;
    if (newEvents.length === 0) return;
    if (soundEnabled) playAlertSound();
    newEvents.forEach((event) => notify(event.message, "success"));
  }, [events, loading, notify, soundEnabled]);

  async function toggleSound() {
    if (soundEnabled) {
      try {
        localStorage.setItem(preferenceKey, "false");
        setSoundEnabled(false);
      } catch (error) {
        notify(error instanceof Error ? error.message : "Unable to save sound preference", "error");
      }
      return;
    }

    try {
      await enableAlertSound();
      localStorage.setItem(preferenceKey, "true");
      setSoundEnabled(true);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to update sound preference", "error");
    }
  }

  return { soundEnabled, toggleSound };
}
