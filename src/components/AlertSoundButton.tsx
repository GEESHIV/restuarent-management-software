import { Bell, Volume2 } from "lucide-react";
import { Button } from "@/components/ui";

export function AlertSoundButton({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) {
  return (
    <Button size="sm" variant="outline" onClick={onToggle}>
      {enabled ? <Volume2 size={15} /> : <Bell size={15} />}
      {enabled ? "Sound on · turn off" : "Enable sound"}
    </Button>
  );
}
