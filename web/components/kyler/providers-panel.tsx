"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Plus, Eye, EyeOff, KeyRound, Check, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { api } from "@/lib/kyler/client";
import {
  nextProviderId,
  validProviderUrl,
  providerHost,
  modelIds,
} from "@/lib/kyler/provider-models";
import {
  providerConnection,
  modelDiscovery,
  needsAttention,
  discoveryHint,
} from "@/lib/kyler/provider-status";
import { ProviderModelPicker } from "./provider-model-picker";
type Provider = {
  id: string;
  adapter: string;
  base_url: string;
  key_configured: boolean;
  models: string[];
  default_model: string | null;
  available_models: string[];
  is_default: boolean;
  checked_at: number | null;
  status: string;
  discovery_status: string;
  discovery_error: string | null;
};
type Preset = { adapter: string; name: string; base_url: string | null; key_required: boolean };
type Catalog = { providers: Provider[]; presets: Preset[] };
type Draft = {
  id: string;
  adapter: string;
  base_url: string;
  key: string;
  models: string[];
  make_default: boolean;
  default_model: string;
  available_models: string[];
};

function mark(name: string) {
  return (
    <span
      aria-hidden
      className="grid size-9 shrink-0 place-items-center rounded-xl border bg-muted/60 font-semibold"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
export function ProvidersPanel() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<Provider | null>();
  const [filter, setFilter] = useState("Providers");
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (editing !== undefined) return;
    let controller: AbortController | undefined;
    function sync() {
      if (document.hidden || controller) return;
      controller = new AbortController();
      const { signal } = controller;
      api<Catalog>("providers", { signal })
        .then((data) => {
          if (!signal.aborted) {
            setCatalog(data);
            setError(false);
          }
        })
        .catch(() => {
          if (!signal.aborted) setError(true);
        })
        .finally(() => {
          controller = undefined;
        });
    }
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [reload, editing]);
  const providers = catalog?.providers ?? [];
  const name = (p: Provider) =>
    catalog?.presets.find((item) => item.adapter === p.adapter)?.name ?? p.adapter;
  const stats = {
    Providers: providers.length,
    "Enabled models": providers.reduce((n, p) => n + p.models.length, 0),
    "Needs attention": providers.filter(needsAttention).length,
  };
  const rows = providers
    .filter(
      (p) =>
        (filter === "Providers" ||
          (filter === "Enabled models" ? p.models.length : needsAttention(p))) &&
        [name(p), providerHost(p.base_url), ...p.models].some((s) =>
          s.toLowerCase().includes(query.trim().toLowerCase()),
        ),
    )
    .sort((a, b) => Number(b.is_default) - Number(a.is_default));
  return (
    <div className="space-y-5 text-sm">
      {error && (
        <div role="alert">
          Could not load provider settings.{" "}
          <Button variant="outline" onClick={() => setReload((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}
      {!catalog && !error && <p role="status">Loading providers…</p>}
      {catalog && (
        <>
          <div className="grid grid-cols-3 divide-x overflow-hidden rounded-xl border">
            {Object.entries(stats).map(([label, count]) => (
              <button
                key={label}
                aria-pressed={filter === label}
                onClick={() => setFilter(filter === label ? "Providers" : label)}
                className="flex flex-col gap-1 p-3 text-left hover:bg-muted/50 aria-pressed:bg-muted/70 sm:px-5"
              >
                <span className="text-xs text-muted-foreground">{label}</span>
                <strong
                  className={
                    label === "Needs attention" && count
                      ? "text-xl text-amber-600"
                      : "text-xl font-medium"
                  }
                >
                  {count}
                </strong>
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3">
            {providers.length > 3 || query ? (
              <Input
                type="search"
                aria-label="Search providers"
                placeholder="Search providers or models"
                className="max-w-xs"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            ) : (
              <h3 className="font-medium">Connections</h3>
            )}
            <Button disabled={!catalog.presets.length} onClick={() => setEditing(null)}>
              <Plus />
              Add provider
            </Button>
          </div>
          <div className="divide-y overflow-hidden rounded-xl border">
            {rows.map((p) => {
              const status = providerConnection(p.status);
              return (
                <button
                  key={p.id}
                  onClick={() => setEditing(p)}
                  className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset"
                >
                  {mark(name(p))}
                  <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
                    <span className="grid min-w-0 flex-1 basis-44 gap-1">
                      <span className="truncate font-medium">
                        {name(p)}{" "}
                        {p.is_default && (
                          <span className="ml-1 rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                            Default
                          </span>
                        )}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {providerHost(p.base_url) || "Invalid URL"} · {p.models.length} enabled
                      </span>
                    </span>
                    <span className="grid min-w-0 gap-1 text-xs text-muted-foreground sm:justify-items-end">
                      <span className="flex items-center gap-2">
                        <span className={"size-2 shrink-0 rounded-full " + status.tone} />
                        {status.label}
                      </span>
                      <span className="max-w-52 truncate">
                        {p.discovery_status === "stale" || p.discovery_error
                          ? "Model list outdated"
                          : p.default_model || "No default model"}
                      </span>
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </button>
              );
            })}
            {!rows.length && (
              <p className="p-8 text-center text-muted-foreground">
                {providers.length ? "No matching providers." : "Add a provider to get started."}
              </p>
            )}
          </div>
          {editing !== undefined && (
            <ProviderEditor
              catalog={catalog}
              previous={editing}
              close={(next) => {
                setEditing(undefined);
                if (next) {
                  setCatalog(next);
                  setFilter("Providers");
                  setQuery("");
                  window.dispatchEvent(new Event("kyler:providers-changed"));
                }
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function initialDraft(
  catalog: Catalog,
  preset: Pick<Preset, "adapter" | "base_url">,
  previous?: Provider | null,
): Draft {
  const models = previous?.models ?? [];
  return {
    id: previous?.id ?? nextProviderId(preset.adapter, catalog.providers),
    adapter: preset.adapter,
    base_url: previous?.base_url ?? preset.base_url ?? "",
    key: "",
    models,
    make_default: previous?.is_default ?? false,
    default_model: previous?.default_model ?? models[0] ?? "",
    available_models: previous?.available_models ?? [],
  };
}
function failure(message: string) {
  const hint = discoveryHint(message);
  if (hint) return hint;
  if (/401|authentication|unauthorized/i.test(message))
    return "Authentication failed. Check the API key.";
  if (/403|forbidden|permission/i.test(message))
    return "Permission denied. Check access for this key.";
  if (/429|rate limit/i.test(message)) return "Rate limited. Try again later.";
  if (/timeout|timed out/i.test(message)) return "Connection timed out. Check the endpoint.";
  return "Request failed. Check the URL, key, model IDs and server configuration.";
}

function ProviderEditor({
  catalog,
  previous,
  close,
}: {
  catalog: Catalog;
  previous: Provider | null;
  close: (next?: Catalog) => void;
}) {
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    previous ? initialDraft(catalog, previous, previous) : undefined,
  );
  const [search, setSearch] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState("");
  const [replace, setReplace] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [pending, setPending] = useState("");
  const [deleting, setDeleting] = useState(false);
  const preset = catalog.presets.find((p) => p.adapter === draft?.adapter);
  function dismiss() {
    if (!busy && (!(dirty || pending.trim()) || window.confirm("Discard unsaved changes?")))
      close();
  }
  function update(patch: Partial<Draft>) {
    setDirty(true);
    setError("");
    setDeleting(false);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  }
  function resetConnection(patch: Partial<Draft>) {
    setChecked("");
    setReplace(false);
    setReveal(false);
    setPending("");
    update({ key: "", available_models: [], ...patch });
  }
  const same =
    previous &&
    previous.adapter === draft?.adapter &&
    previous.base_url.replace(/\/+$/, "") === draft.base_url.trim().replace(/\/+$/, "");
  const stored = same && previous.key_configured;
  const testedSaved = !!checked && same && !draft?.key;
  const invalidKey = !!draft?.key && !/^[!-~]{1,4096}$/.test(draft.key);
  const valid =
    draft &&
    validProviderUrl(draft.base_url) &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(draft.id) &&
    (draft.key ? !invalidKey : !replace && (stored || !preset?.key_required)) &&
    draft.models.length <= 1000;
  async function run(action: "test" | "save" | "delete") {
    if (!draft || busy) return;
    setBusy(action);
    setError("");
    setChecked("");
    const path = "providers/" + encodeURIComponent(draft.id);
    const body = JSON.stringify({
      adapter: draft.adapter,
      base_url: draft.base_url.trim(),
      models: draft.models,
      default_model: draft.default_model || null,
      key: draft.key || null,
      make_default: draft.make_default,
    });
    try {
      if (action === "test") {
        const result = await api<{ models: string[] }>(path + "/test", { method: "POST", body });
        const available_models = modelIds(result.models);
        setDraft({ ...draft, available_models });
        setChecked(available_models.length + " models found · " + new Date().toLocaleTimeString());
      } else
        close(
          await api<Catalog>(
            path,
            action === "delete" ? { method: "DELETE" } : { method: "PUT", body },
          ),
        );
    } catch (reason) {
      setError(failure(reason instanceof Error ? reason.message : ""));
    } finally {
      setBusy("");
    }
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <SheetContent
        showCloseButton={!busy}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[34rem]"
      >
        <SheetHeader className="border-b px-5 pr-12">
          <SheetTitle>{draft ? (preset?.name ?? draft.adapter) : "Add provider"}</SheetTitle>
          <SheetDescription>
            {draft
              ? previous
                ? "Edit connection and models"
                : "Set up connection and models"
              : "Choose a provider type."}
          </SheetDescription>
        </SheetHeader>
        {!draft ? (
          <div className="min-h-0 overflow-y-auto p-5">
            <Input
              type="search"
              placeholder="Search provider types"
              aria-label="Search provider types"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="mt-3 space-y-1 empty:after:content-['No_matching_providers']">
              {catalog.presets
                .filter((p) =>
                  [p.name, p.adapter].some((v) =>
                    v.toLowerCase().includes(search.trim().toLowerCase()),
                  ),
                )
                .map((p) => (
                  <button
                    key={p.adapter}
                    className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-muted"
                    onClick={() => setDraft(initialDraft(catalog, p))}
                  >
                    {mark(p.name)}
                    <span className="grid flex-1 gap-1">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {providerHost(p.base_url ?? "") || "Custom endpoint"}
                      </span>
                    </span>
                    <ChevronRight className="size-4" />
                  </button>
                ))}
            </div>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <fieldset disabled={!!busy || deleting} className="min-w-0 space-y-5 p-5">
                <label className="grid gap-2 font-medium">
                  Base URL
                  <Input
                    type="url"
                    value={draft.base_url}
                    placeholder="https://"
                    onChange={(e) => resetConnection({ base_url: e.target.value })}
                  />
                </label>
                {draft.base_url && !validProviderUrl(draft.base_url) && (
                  <p role="alert">
                    Use HTTP or HTTPS without credentials, query parameters or fragments.
                  </p>
                )}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">
                      API key {preset && !preset.key_required ? "(optional)" : ""}
                    </span>
                    {stored && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setReplace(!replace);
                          setReveal(false);
                          setChecked("");
                          if (draft.key)
                            update({ key: "", available_models: previous.available_models });
                        }}
                      >
                        {replace ? "Cancel replacement" : "Change"}
                      </Button>
                    )}
                  </div>
                  {stored && !replace ? (
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                      <KeyRound className="size-4" />
                      Key configured
                    </p>
                  ) : (
                    <div className="flex gap-2">
                      <Input
                        aria-label="API key"
                        type={reveal ? "text" : "password"}
                        autoComplete="new-password"
                        placeholder="Enter API key"
                        value={draft.key}
                        onChange={(e) => {
                          setChecked("");
                          update({ key: e.target.value, available_models: [] });
                        }}
                      />
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={reveal ? "Hide key" : "Show key"}
                        onClick={() => setReveal(!reveal)}
                      >
                        {reveal ? <EyeOff /> : <Eye />}
                      </Button>
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  {invalidKey && (
                    <p role="alert" className="text-xs text-destructive">
                      Use up to 4,096 printable ASCII characters without spaces.
                    </p>
                  )}
                  <Button variant="outline" disabled={!valid || !!busy} onClick={() => run("test")}>
                    {busy === "test" && <LoaderCircle className="animate-spin" />}Test &amp; fetch
                    models
                  </Button>
                  <p className="text-xs text-muted-foreground" role="status">
                    {checked ? (
                      <span className="inline-flex items-center gap-1">
                        <Check className="size-3 text-emerald-500" />
                        {checked}
                      </span>
                    ) : (
                      "Checks the model list only. No chat request is sent."
                    )}
                  </p>
                </div>
                <ProviderModelPicker
                  key={draft.adapter + ":" + draft.base_url}
                  draft={draft}
                  update={update}
                  pending={pending}
                  setPending={setPending}
                  verified={
                    !!checked || !!(same && !replace && previous.discovery_status === "ready")
                  }
                />
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={previous?.is_default}
                    checked={draft.make_default}
                    onChange={(e) => update({ make_default: e.target.checked })}
                  />
                  Use as default provider
                </label>
                {previous?.is_default && (
                  <p className="text-xs text-muted-foreground">
                    Choose another default provider before deleting this one.
                  </p>
                )}
                <details className="border-t pt-4">
                  <summary className="cursor-pointer font-medium">Advanced</summary>
                  <label className="mt-4 grid gap-2">
                    Provider type
                    <select
                      className="rounded-lg border bg-background p-2"
                      value={draft.adapter}
                      onChange={(e) => {
                        const p = catalog.presets.find((item) => item.adapter === e.target.value);
                        if (
                          p &&
                          window.confirm("Reset the URL, key and models for this provider type?")
                        )
                          resetConnection({
                            ...initialDraft(catalog, p),
                            id: previous?.id ?? nextProviderId(p.adapter, catalog.providers),
                            make_default: draft.make_default,
                          });
                      }}
                    >
                      {!preset && <option>{draft.adapter}</option>}
                      {catalog.presets.map((p) => (
                        <option key={p.adapter} value={p.adapter}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {previous && (
                    <div className="mt-4 space-y-1 text-xs text-muted-foreground">
                      <p>
                        Saved connection ·{" "}
                        {
                          providerConnection(
                            testedSaved && previous.status === "untested"
                              ? "reachable"
                              : previous.status,
                          ).label
                        }
                      </p>
                      <p>{modelDiscovery(testedSaved ? "ready" : previous.discovery_status)}</p>
                      {!testedSaved && previous.discovery_error && (
                        <p>{failure(previous.discovery_error)}</p>
                      )}
                      {!testedSaved && previous.checked_at != null && (
                        <p>Last checked · {new Date(previous.checked_at).toLocaleString()}</p>
                      )}
                    </div>
                  )}
                </details>
              </fieldset>
            </div>
            <div className="space-y-3 border-t p-4">
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              {deleting ? (
                <>
                  <p>Delete this connection? Existing conversations may need a different model.</p>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" disabled={!!busy} onClick={() => setDeleting(false)}>
                      Cancel
                    </Button>
                    <Button variant="destructive" disabled={!!busy} onClick={() => run("delete")}>
                      Confirm deletion
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  {draft.models.length > 1000 ? (
                    <p>Enable up to 1,000 models.</p>
                  ) : draft.make_default && !draft.models.length ? (
                    <p>Enable a model for the default provider.</p>
                  ) : pending.trim() ? (
                    <p>Add or clear the pending model IDs before saving.</p>
                  ) : null}
                  <div className="flex gap-2">
                    {previous && !previous.is_default && (
                      <Button
                        variant="destructive"
                        disabled={!!busy}
                        onClick={() => setDeleting(true)}
                      >
                        Delete
                      </Button>
                    )}
                    <Button
                      className="ml-auto"
                      variant="outline"
                      disabled={!!busy}
                      onClick={dismiss}
                    >
                      Cancel
                    </Button>
                    <Button
                      disabled={
                        !!busy ||
                        !valid ||
                        !!pending.trim() ||
                        (draft.make_default && !draft.models.length)
                      }
                      onClick={() => run("save")}
                    >
                      {busy === "save" ? "Saving…" : "Save"}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
