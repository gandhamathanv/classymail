"use client";

/** GET-form checkbox that submits its form on change; the server reads `?unclassified=1`. */
export function UnclassifiedToggle({
  checked,
  count,
  disabled = false,
}: {
  checked: boolean;
  count: number;
  disabled?: boolean;
}) {
  return (
    <label
      className="flex h-8 items-center gap-2 text-sm select-none"
      title={disabled ? "A category filter only matches classified emails" : undefined}
    >
      <input
        type="checkbox"
        name="unclassified"
        value="1"
        defaultChecked={checked}
        disabled={disabled}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="size-4 accent-primary"
      />
      Show unclassified ({count})
    </label>
  );
}
