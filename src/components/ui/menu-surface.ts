// The prototype's floating menu (proto/core/css/overlays.css .menu), shared by the dropdown menu, the popover and the
// select's list: the raised surface with radius 12 and the float shadow, opening from the trigger's corner, 0.96 to 1
// over --dur-3 and back over --dur-3-out. Each Radix part names its own transform origin.
export const menuSurface =
  "z-50 rounded-lg bg-popover text-popover-foreground shadow-float outline-none duration-(--dur-3) ease-out-strong data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-96 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-96 data-[state=closed]:duration-(--dur-3-out) data-[state=closed]:ease-out";

// A row (.menu-item): 32 high, 6 10 padding, radius 8, a 10px gap to its icon. The pointer's row takes the quiet fill;
// the keyboard's row also draws the accent outline inside it, and only that row has an outline in forced colors.
export const menuItem =
  "relative flex min-h-8 cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-foreground select-none data-[highlighted]:bg-fill-selected in-data-[input=keyboard]:data-[highlighted]:outline-solid in-data-[input=keyboard]:data-[highlighted]:outline-2 in-data-[input=keyboard]:data-[highlighted]:-outline-offset-2 in-data-[input=keyboard]:data-[highlighted]:outline-brand data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground";

// A group label (.menu-label) and a separator (.menu-sep) that runs to the menu's edges.
export const menuLabel = "px-2.5 pt-2 pb-1 text-xs font-label text-tertiary";
export const menuSeparator = "pointer-events-none -mx-1 my-1 h-px bg-border";
