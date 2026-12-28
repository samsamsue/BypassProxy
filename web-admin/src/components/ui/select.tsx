import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib";

const selectOpenAttr = "data-bypassproxy-select-open";
let openSelectCount = 0;
let clearSelectTimer: number | undefined;

function markSelectOpen(open: boolean) {
  if (typeof document === "undefined") return;
  if (clearSelectTimer) {
    window.clearTimeout(clearSelectTimer);
    clearSelectTimer = undefined;
  }
  if (open) {
    openSelectCount += 1;
    document.body.setAttribute(selectOpenAttr, "true");
    return;
  }
  openSelectCount = Math.max(0, openSelectCount - 1);
  if (openSelectCount === 0) {
    clearSelectTimer = window.setTimeout(() => {
      document.body.removeAttribute(selectOpenAttr);
      clearSelectTimer = undefined;
    }, 1000);
  }
}

function Select({ onOpenChange, ...props }: React.ComponentPropsWithoutRef<typeof SelectPrimitive.Root>) {
  return (
    <SelectPrimitive.Root
      onOpenChange={(open) => {
        markSelectOpen(open);
        onOpenChange?.(open);
      }}
      {...props}
    />
  );
}

const SelectGroup = SelectPrimitive.Group;
const SelectValue = SelectPrimitive.Value;

function SelectTrigger({ className, children, ...props }: React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      className={cn(
        "flex h-10 w-full items-center justify-between rounded-xl bg-muted px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="h-4 w-4 opacity-50" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

function SelectContent({ className, children, position = "popper", ...props }: React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-bypassproxy-select-content
        className={cn(
          "relative z-[120] max-h-80 min-w-[8rem] overflow-hidden rounded-2xl bg-popover text-foreground shadow-none",
          position === "popper" && "data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1",
          className,
        )}
        position={position}
        {...props}
      >
        <SelectPrimitive.Viewport className={cn("p-1", position === "popper" && "max-h-[min(var(--radix-select-content-available-height,352px),352px)] w-full min-w-[var(--radix-select-trigger-width)] overflow-y-auto")}>{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({ className, children, ...props }: React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item className={cn("relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50", className)} {...props}>
      <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="h-4 w-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

export { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue };
