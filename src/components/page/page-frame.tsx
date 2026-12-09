/**
 * The frame every page but the chat shares (proto/core/css/settings.css .page-frame, .page-col, .page-title): a
 * scroller under the header and one column as wide as the chat's. On a phone the header holds the title, so the
 * column's own `h1` is visually hidden. The rules are in `globals.css`.
 */
export function PageFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div data-page-frame className="scrollbar-thin">
      <div data-page-column>
        <h1 data-page-title className="text-h1 text-foreground">
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}
