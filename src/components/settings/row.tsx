import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export function Row({
  id,
  label,
  labelledControl = true,
  className,
  children,
}: {
  id: string;
  label: string;
  labelledControl?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    // A control that cannot fit beside its label drops under it (proto/core/css/settings.css .set-row).
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5", className)}>
      <Label id={`${id}-label`} htmlFor={labelledControl ? id : undefined} className="w-28 shrink-0">
        {label}
      </Label>
      <div className="min-w-0 flex-auto">{children}</div>
    </div>
  );
}
