import * as React from "react";
import { cn } from "@/lib/cn";

function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    <label
      data-slot="label"
      className={cn("mb-1.5 block text-[12px] font-medium leading-none text-text-muted", className)}
      {...props}
    />
  );
}

export { Label };
