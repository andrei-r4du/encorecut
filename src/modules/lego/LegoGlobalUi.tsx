"use client";

import { GLOBAL_UI } from "@/modules/lego/installed-ui";

/** Renders every installed module's always-on UI (buttons, sheets, toasts). */
export function LegoGlobalUi() {
  return (
    <>
      {GLOBAL_UI.map(({ id, Component }) => (
        <Component key={id} />
      ))}
    </>
  );
}
