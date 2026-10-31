import { Command } from "cmdk";

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string[];
  run: () => void;
}

export function Palette({ open, onOpenChange, actions, container }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: PaletteAction[];
  container: HTMLElement | null;
}) {
  const groups = [...new Set(actions.map((a) => a.group))];
  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Command menu"
      container={container ?? undefined}
      overlayClassName="sg-palette-overlay"
      contentClassName="sg-palette"
    >
      <Command.Input placeholder="Type a command or search tasks…" />
      <Command.List>
        <Command.Empty>No results</Command.Empty>
        {groups.map((g) => (
          <Command.Group key={g} heading={g}>
            {actions
              .filter((a) => a.group === g)
              .map((a) => (
                <Command.Item
                  key={a.id}
                  value={`${a.group} ${a.label}`}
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
      </Command.List>
    </Command.Dialog>
  );
}
