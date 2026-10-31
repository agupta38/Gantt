import { Command } from "cmdk";
import { useEffect, useState } from "react";

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string[];
  run: () => void;
}

export type PaletteMode = "commands" | "new-task";

export function Palette({ open, mode, onOpenChange, actions, onCreate, container }: {
  open: boolean;
  mode: PaletteMode;
  onOpenChange: (open: boolean) => void;
  actions: PaletteAction[];
  onCreate: (name: string) => void;
  container: HTMLElement | null;
}) {
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (open) setSearch("");
  }, [open, mode]);
  const groups = [...new Set(actions.map((a) => a.group))];
  const name = search.trim();
  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label={mode === "new-task" ? "New task" : "Command menu"}
      container={container ?? undefined}
      overlayClassName="sg-palette-overlay"
      contentClassName="sg-palette"
      shouldFilter={mode === "commands"}
    >
      <Command.Input
        value={search}
        onValueChange={setSearch}
        placeholder={mode === "new-task" ? "Name of the new task…" : "Type a command or search tasks…"}
      />
      <Command.List>
        {mode === "new-task" ? (
          name ? (
            <Command.Item value="create" onSelect={() => (onOpenChange(false), onCreate(name))}>
              <span>Add task “{name}”</span>
              <kbd>↵</kbd>
            </Command.Item>
          ) : (
            <div className="sg-palette-hint">Type a name, then press Enter. Duration defaults to 1d.</div>
          )
        ) : (
          <>
            <Command.Empty>No results</Command.Empty>
            {groups.map((g) => (
              <Command.Group key={g} heading={g}>
                {actions
                  .filter((a) => a.group === g)
                  .map((a) => (
                    <Command.Item
                      key={a.id}
                      value={`${a.group} ${a.label} ${a.id}`}
                      keywords={a.keywords}
                      onSelect={() => {
                        onOpenChange(false);
                        a.run();
                      }}
                    >
                      <span>{a.label}</span>
                      {a.hint ? <kbd>{a.hint}</kbd> : null}
                    </Command.Item>
                  ))}
              </Command.Group>
            ))}
          </>
        )}
      </Command.List>
    </Command.Dialog>
  );
}
