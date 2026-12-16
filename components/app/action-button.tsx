"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/app/_lib/data";

type Props = Omit<React.ComponentProps<typeof Button>, "onClick"> & {
  action: () => Promise<ActionResult>;
  /** Optional window.confirm prompt before running. */
  confirmMessage?: string;
  icon?: React.ReactNode;
};

/** Button that runs a server action and reports the result with a toast. */
export function ActionButton({ action, confirmMessage, icon, children, disabled, ...props }: Props) {
  const [pending, start] = useTransition();
  return (
    <Button
      {...props}
      disabled={disabled || pending}
      onClick={() => {
        if (confirmMessage && !window.confirm(confirmMessage)) return;
        start(async () => {
          try {
            const r = await action();
            if (r.ok) toast.success(r.message);
            else toast.error(r.error);
          } catch {
            toast.error("Request failed");
          }
        });
      }}
    >
      {pending ? <Loader2Icon className="animate-spin" aria-hidden /> : icon}
      {children}
    </Button>
  );
}
