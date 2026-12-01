import { Figure, type FigureName } from "@/components/figure";

export function EmptyPage({ figure, title, label }: { figure: FigureName; title: string; label: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto pt-[8vh] scrollbar-thin">
      <h1 className="sr-only">{title}</h1>
      <div className="w-40 animate-rise">
        <Figure name={figure} />
      </div>
      <p className="mt-6 text-sm text-muted-foreground">{label}</p>
    </div>
  );
}
