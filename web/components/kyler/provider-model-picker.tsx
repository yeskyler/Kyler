import { useState } from "react";
import { Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { modelIds, selectModels } from "@/lib/kyler/provider-models";

type Selection = { models: string[]; default_model: string };
export function ProviderModelPicker({
  draft,
  update,
  pending,
  setPending,
  verified,
}: {
  draft: Selection & { available_models: string[] };
  update: (patch: Partial<Selection>) => void;
  pending: string;
  setPending: (value: string) => void;
  verified: boolean;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [manual, setManual] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const enabled = new Set(draft.models);
  const discovered = new Set(draft.available_models);
  const all = modelIds([...draft.available_models, ...manual, ...draft.models]);
  const visible = all.filter(
    (id) =>
      id.toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === "All" || (filter === "Enabled" ? enabled.has(id) : !discovered.has(id))),
  );
  function toggle(ids: string[], on: boolean) {
    if (!on) setManual(modelIds([...manual, ...ids.filter((id) => !discovered.has(id))]));
    update(selectModels(draft.models, ids, on, draft.default_model));
    setNotice("");
  }
  function add() {
    const raw = pending.split(/[,\s]+/).filter(Boolean);
    const ids = modelIds(raw);
    if (!ids.length) return;
    if (ids.some((id) => new TextEncoder().encode(id).length > 256)) {
      setNotice("Each model ID must be 256 bytes or less.");
      return;
    }
    const added = ids.filter((id) => !enabled.has(id));
    toggle(added, true);
    setManual(modelIds([...manual, ...ids.filter((id) => !discovered.has(id))]));
    setNotice(raw.length > added.length ? "Duplicates skipped." : "");
    setPending("");
    setFilter("Enabled");
    setQuery("");
  }
  return (
    <section className="space-y-3 border-t pt-4">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Models</h4>
        <span className="text-xs text-muted-foreground">{enabled.size} enabled</span>
      </div>
      <div className="flex gap-2">
        <Input
          type="search"
          placeholder="Search models"
          aria-label="Search models"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Filter models"
          className="rounded-lg border bg-background px-2 text-xs"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option>All</option>
          <option>Enabled</option>
          <option value="Custom">{verified ? "Custom" : "Unverified"}</option>
        </select>
      </div>
      <div className="overflow-hidden rounded-xl border">
        <div className="flex items-center gap-1 border-b bg-muted/40 p-1 text-xs">
          <span className="mr-auto pl-2 text-muted-foreground">{visible.length} shown</span>
          <Button
            size="xs"
            variant="ghost"
            disabled={!visible.length}
            onClick={() => toggle(visible, true)}
          >
            Select all
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!visible.length}
            onClick={() => toggle(visible, false)}
          >
            Clear selection
          </Button>
        </div>
        <div className="max-h-64 divide-y overflow-auto">
          {visible.map((id) => {
            const active = draft.default_model === id;
            const custom = !discovered.has(id);
            return (
              <div key={id} className="flex items-center gap-1 px-2 py-1.5 hover:bg-muted/40">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 pl-1">
                  <input
                    type="checkbox"
                    checked={enabled.has(id)}
                    onChange={(e) => toggle([id], e.target.checked)}
                  />
                  <span className="break-all">{id}</span>
                </label>
                {custom && (
                  <span className="text-xs text-muted-foreground">
                    {verified ? "Custom" : "Unverified"}
                  </span>
                )}
                {active && <span className="text-xs">Default</span>}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={"Set default model " + id}
                  aria-pressed={active}
                  onClick={() => update(selectModels(draft.models, [id], true, id))}
                >
                  <Star
                    className={active ? "fill-current text-amber-500" : "text-muted-foreground"}
                  />
                </Button>
                {custom && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={"Remove " + id}
                    onClick={() => {
                      setManual(manual.filter((m) => m !== id));
                      update(selectModels(draft.models, [id], false, draft.default_model));
                    }}
                  >
                    <X />
                  </Button>
                )}
              </div>
            );
          })}
          {!visible.length && (
            <p className="p-4 text-center text-xs text-muted-foreground">
              {all.length ? "No matching models." : "Fetch models or enter model IDs below."}
            </p>
          )}
        </div>
      </div>
      <p className="break-all text-xs text-muted-foreground">
        {draft.default_model
          ? "Default model · " + draft.default_model
          : "Star a model to make it the default."}
      </p>
      <div className="flex items-start gap-2">
        <textarea
          rows={1}
          aria-label="Model IDs"
          placeholder="Paste model IDs, separated by commas or spaces"
          className="min-w-0 flex-1 rounded-lg border bg-transparent px-3 py-1.5 text-sm"
          value={pending}
          onChange={(e) => setPending(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button variant="outline" disabled={!pending.trim()} onClick={add}>
          Add
        </Button>
      </div>
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
    </section>
  );
}
