import type { OpenRouterModel } from "@/lib/api";
import { LLM_DEFAULT_MODELS } from "@sketch/shared";
import { Button } from "@sketch/ui/components/button";
import { Checkbox } from "@sketch/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@sketch/ui/components/dropdown-menu";
import { Input } from "@sketch/ui/components/input";
import { Label } from "@sketch/ui/components/label";
import { ScrollArea } from "@sketch/ui/components/scroll-area";
import { ChevronDownIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

function formatPrice(value: string | null): string {
  if (value == null) return "Pricing unavailable";
  const perMillion = Number(value) * 1_000_000;
  if (!Number.isFinite(perMillion)) return "Pricing unavailable";
  if (perMillion === 0) return "Free";
  return `$${perMillion.toLocaleString(undefined, { maximumFractionDigits: 2 })}/1M`;
}

interface ModelPickerProps {
  models: OpenRouterModel[];
  value: string;
  onChange: (modelId: string) => void;
  customMode: boolean;
  onCustomModeChange: (custom: boolean) => void;
  customAcknowledged: boolean;
  onCustomAcknowledgedChange: (acknowledged: boolean) => void;
  catalog: {
    loaded: boolean;
    loading: boolean;
    error?: string | null;
    canLoad: boolean;
    load: () => void;
  };
}

export function ModelPicker({
  models,
  value,
  onChange,
  customMode,
  onCustomModeChange,
  customAcknowledged,
  onCustomAcknowledgedChange,
  catalog,
}: ModelPickerProps) {
  const [query, setQuery] = useState("");
  const [showIncompatible, setShowIncompatible] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (catalog.loaded && value.length > 0 && !models.some((model) => model.id === value)) {
      onCustomModeChange(true);
    }
  }, [catalog.loaded, models, onCustomModeChange, value]);

  const visibleModels = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return models
      .filter((model) => showIncompatible || model.compatible)
      .filter(
        (model) =>
          normalizedQuery.length === 0 ||
          model.name.toLowerCase().includes(normalizedQuery) ||
          model.id.toLowerCase().includes(normalizedQuery),
      )
      .sort((left, right) => {
        const rank = (model: OpenRouterModel) =>
          model.id === value ? 0 : model.id === LLM_DEFAULT_MODELS.openrouter ? 1 : 2;
        return rank(left) - rank(right) || left.name.localeCompare(right.name);
      });
  }, [models, query, showIncompatible, value]);
  const selectedModel = models.find((model) => model.id === value);

  const loadCatalog = () => {
    if (!catalog.loaded && !catalog.loading && catalog.canLoad) catalog.load();
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="openrouter-model-trigger">OpenRouter model</Label>
        <DropdownMenu
          modal={false}
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (nextOpen) loadCatalog();
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              id="openrouter-model-trigger"
              type="button"
              variant="outline"
              aria-label="OpenRouter model"
              disabled={!catalog.canLoad && !catalog.loaded}
              className="w-full justify-between px-3 font-normal"
            >
              <span className="truncate">{selectedModel?.name || value || "Select a model"}</span>
              {catalog.loading ? <LoaderCircleIcon className="animate-spin" /> : <ChevronDownIcon />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-[var(--radix-dropdown-menu-trigger-width)] overflow-hidden p-0"
          >
            <div className="border-b p-2" onKeyDown={(event) => event.stopPropagation()}>
              <Input
                id="openrouter-model-search"
                type="search"
                aria-label="Search OpenRouter models"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search models by name or ID"
                autoFocus
              />
            </div>
            <ScrollArea className="h-64">
              {catalog.loading ? (
                <div className="flex h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircleIcon className="size-4 animate-spin" />
                  Loading models…
                </div>
              ) : catalog.error ? (
                <div className="space-y-2 p-3 text-sm">
                  <p className="text-destructive">{catalog.error}</p>
                  <Button type="button" size="sm" variant="outline" onClick={catalog.load}>
                    Retry
                  </Button>
                </div>
              ) : catalog.loaded ? (
                <>
                  {visibleModels.map((model) => (
                    <DropdownMenuItem
                      key={model.id}
                      textValue={`${model.name} ${model.id}`}
                      className={`block cursor-pointer rounded-none border-b p-3 last:border-b-0 ${model.id === value ? "bg-primary/5" : ""}`}
                      onSelect={() => {
                        onCustomModeChange(false);
                        onCustomAcknowledgedChange(false);
                        onChange(model.id);
                        setOpen(false);
                      }}
                    >
                      <span className="block text-sm font-medium">{model.name}</span>
                      <span className="block font-mono text-xs text-muted-foreground">{model.id}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {model.contextLength
                          ? `${model.contextLength.toLocaleString()} context`
                          : "Context unavailable"}
                        {" · Input "}
                        {formatPrice(model.promptPrice)} · Output {formatPrice(model.completionPrice)}
                      </span>
                      {!model.compatible ? (
                        <span className="mt-1 block text-xs text-destructive">
                          {model.compatibilityIssues.join(" · ")}
                        </span>
                      ) : null}
                    </DropdownMenuItem>
                  ))}
                  {visibleModels.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">No matching models</p>
                  ) : null}
                </>
              ) : (
                <p className="p-3 text-sm text-muted-foreground">Open the dropdown to load models.</p>
              )}
            </ScrollArea>
            <div className="flex items-center gap-2 border-t p-3">
              <Checkbox
                id="show-incompatible-models"
                checked={showIncompatible}
                onCheckedChange={(checked) => setShowIncompatible(checked === true)}
              />
              <Label htmlFor="show-incompatible-models" className="text-xs font-normal text-muted-foreground">
                Show incompatible models
              </Label>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto px-0"
        onClick={() => {
          if (customMode) {
            onCustomModeChange(false);
            setOpen(true);
            loadCatalog();
          } else {
            onCustomModeChange(true);
          }
        }}
      >
        {customMode ? "Choose from catalog" : "Use custom model ID"}
      </Button>
      {customMode ? (
        <div className="space-y-2 rounded-md border border-warning/40 bg-warning/5 p-3">
          <Label htmlFor="custom-model-id" className="text-xs">
            Custom model ID
          </Label>
          <Input
            id="custom-model-id"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="font-mono"
          />
          <div className="flex items-start gap-2">
            <Checkbox
              id="custom-model-acknowledgement"
              checked={customAcknowledged}
              onCheckedChange={(checked) => onCustomAcknowledgedChange(checked === true)}
            />
            <Label
              htmlFor="custom-model-acknowledgement"
              className="text-xs font-normal leading-snug text-muted-foreground"
            >
              I understand Sketch could not verify this model's compatibility.
            </Label>
          </div>
        </div>
      ) : null}
    </div>
  );
}
