import { ModelPicker } from "@/components/llm/model-picker";
import { type OpenRouterModel, api } from "@/lib/api";
import { LLM_DEFAULT_MODELS, type LlmProvider } from "@sketch/shared";
import { Button } from "@sketch/ui/components/button";
import { Input } from "@sketch/ui/components/input";
import { Label } from "@sketch/ui/components/label";
import { cn } from "@sketch/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

const PROVIDER_LABELS: Record<LlmProvider, string> = {
  anthropic: "Anthropic",
  bedrock: "AWS Bedrock",
  openrouter: "OpenRouter",
};

const BEDROCK_REGIONS = ["us-east-1", "us-west-2", "eu-west-1", "eu-west-3", "ap-southeast-1", "ap-northeast-1"];

interface StepConfigureLLMProps {
  initialProvider?: LlmProvider;
  initialModelId?: string | null;
  initialConnected?: boolean;
  onNext: (data: { provider: LlmProvider; modelId: string; connected: boolean }) => void;
}

function ProviderCard({
  provider,
  selected,
  onSelect,
}: {
  provider: LlmProvider;
  selected: boolean;
  onSelect: () => void;
}) {
  const descriptions: Record<LlmProvider, string> = {
    anthropic: "Use an Anthropic API key",
    openrouter: "Choose from OpenRouter's model catalog",
    bedrock: "Use Claude through your AWS account",
  };
  return (
    <button
      type="button"
      aria-label={PROVIDER_LABELS[provider]}
      onClick={onSelect}
      className={cn(
        "rounded-lg border p-3 text-left transition-all",
        selected
          ? "border-primary bg-primary/5 ring-1 ring-primary/20"
          : "border-border bg-card hover:border-muted-foreground/30",
      )}
    >
      <span className="block text-sm font-medium">{PROVIDER_LABELS[provider]}</span>
      <span className="mt-1 block text-xs text-muted-foreground">{descriptions[provider]}</span>
    </button>
  );
}

export function StepConfigureLLM({ initialProvider, initialModelId, initialConnected, onNext }: StepConfigureLLMProps) {
  const [provider, setProvider] = useState<LlmProvider>(initialProvider ?? "anthropic");
  const [apiKey, setApiKey] = useState("");
  const [awsAccessKey, setAwsAccessKey] = useState("");
  const [awsSecretKey, setAwsSecretKey] = useState("");
  const [awsRegion, setAwsRegion] = useState("us-east-1");
  const [modelId, setModelId] = useState(initialModelId ?? LLM_DEFAULT_MODELS[initialProvider ?? "anthropic"]);
  const [models, setModels] = useState<OpenRouterModel[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [customAcknowledged, setCustomAcknowledged] = useState(false);
  const [usingCustomModel, setUsingCustomModel] = useState(false);
  const [isConnected, setIsConnected] = useState(initialConnected ?? false);
  const [error, setError] = useState("");

  const chooseProvider = (nextProvider: LlmProvider) => {
    setProvider(nextProvider);
    setModelId(LLM_DEFAULT_MODELS[nextProvider]);
    setCatalogLoaded(false);
    setModels([]);
    setCustomAcknowledged(false);
    setUsingCustomModel(false);
    setError("");
    catalogMutation.reset();
  };

  const catalogMutation = useMutation({
    mutationFn: () => api.setup.openRouterModels(apiKey.trim()),
    onSuccess: (catalog) => {
      setModels(catalog.models);
      setCatalogLoaded(true);
      const compatibleIds = new Set(catalog.models.filter((model) => model.compatible).map((model) => model.id));
      setModelId((current) =>
        compatibleIds.has(current)
          ? current
          : compatibleIds.has(LLM_DEFAULT_MODELS.openrouter)
            ? LLM_DEFAULT_MODELS.openrouter
            : (catalog.models.find((model) => model.compatible)?.id ?? ""),
      );
      if (catalog.stale) setError("OpenRouter is unavailable. Showing a cached model catalog.");
    },
  });

  const canConnect =
    provider === "bedrock"
      ? Boolean(awsAccessKey.trim() && awsSecretKey.trim() && awsRegion.trim())
      : provider === "openrouter"
        ? Boolean(apiKey.trim() && modelId.trim() && (usingCustomModel ? customAcknowledged : catalogLoaded))
        : Boolean(apiKey.trim());

  const llmMutation = useMutation({
    mutationFn: async () => {
      if (provider === "bedrock") {
        const payload = {
          provider,
          awsAccessKeyId: awsAccessKey.trim(),
          awsSecretAccessKey: awsSecretKey.trim(),
          awsRegion: awsRegion.trim(),
          modelId: modelId.trim(),
        } as const;
        await api.setup.verifyLlm(payload);
        await api.setup.llm(payload);
        return;
      }
      const payload = { provider, apiKey: apiKey.trim(), modelId: modelId.trim() } as const;
      await api.setup.verifyLlm(payload);
      await api.setup.llm(payload);
    },
    onSuccess: () => {
      setIsConnected(true);
      setApiKey("");
      setAwsAccessKey("");
      setAwsSecretKey("");
      toast.success(`Connected to ${PROVIDER_LABELS[provider]} using ${modelId}.`);
    },
    onError: (err: Error) => setError(err.message),
  });

  if (isConnected) {
    return (
      <div className="w-full max-w-[640px] space-y-6">
        <div className="rounded-lg border bg-card p-5">
          <p className="text-sm font-medium">Connected to {PROVIDER_LABELS[provider]}</p>
          <p className="mt-1 font-mono text-xs text-muted-foreground">Workspace default: {modelId}</p>
        </div>
        <Button className="w-full" onClick={() => onNext({ provider, modelId, connected: true })}>
          Continue
        </Button>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[640px]">
      <h1 className="text-xl font-semibold">Connect your LLM</h1>
      <p className="mb-6 mt-1 text-sm text-muted-foreground">Choose a provider and workspace default model.</p>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(["anthropic", "openrouter", "bedrock"] as const).map((item) => (
            <ProviderCard
              key={item}
              provider={item}
              selected={provider === item}
              onSelect={() => chooseProvider(item)}
            />
          ))}
        </div>

        {provider === "bedrock" ? (
          <div className="grid gap-3">
            <Label htmlFor="awsAccess">AWS Access Key ID</Label>
            <Input id="awsAccess" value={awsAccessKey} onChange={(event) => setAwsAccessKey(event.target.value)} />
            <Label htmlFor="awsSecret">AWS Secret Access Key</Label>
            <Input
              id="awsSecret"
              type="password"
              value={awsSecretKey}
              onChange={(event) => setAwsSecretKey(event.target.value)}
            />
            <Label htmlFor="awsRegion">AWS Region</Label>
            <select
              id="awsRegion"
              value={awsRegion}
              onChange={(event) => setAwsRegion(event.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-xs font-mono text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {BEDROCK_REGIONS.map((region) => (
                <option key={region} value={region}>
                  {region}
                </option>
              ))}
            </select>
            <Label htmlFor="bedrockModel">Advanced model ID</Label>
            <Input
              id="bedrockModel"
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
              className="font-mono"
            />
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <Label htmlFor="apiKey">API Key</Label>
              <Input
                id="apiKey"
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setCatalogLoaded(false);
                  setModels([]);
                  setUsingCustomModel(false);
                  catalogMutation.reset();
                }}
                placeholder={provider === "openrouter" ? "sk-or-v1-..." : "sk-ant-..."}
                className="mt-1.5 font-mono"
              />
            </div>
            {provider === "openrouter" ? (
              <ModelPicker
                models={models}
                value={modelId}
                onChange={setModelId}
                customMode={usingCustomModel}
                onCustomModeChange={setUsingCustomModel}
                customAcknowledged={customAcknowledged}
                onCustomAcknowledgedChange={setCustomAcknowledged}
                catalog={{
                  loaded: catalogLoaded,
                  loading: catalogMutation.isPending,
                  error: catalogMutation.error?.message,
                  canLoad: Boolean(apiKey.trim()),
                  load: () => {
                    setError("");
                    catalogMutation.mutate();
                  },
                }}
              />
            ) : (
              <div>
                <Label htmlFor="anthropicModel">Advanced model ID</Label>
                <Input
                  id="anthropicModel"
                  value={modelId}
                  onChange={(event) => setModelId(event.target.value)}
                  className="mt-1.5 font-mono"
                />
              </div>
            )}
          </div>
        )}

        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <p className="text-xs text-muted-foreground">
          This model becomes the workspace default for subsequent agent runs.
        </p>
        <Button
          className="w-full"
          disabled={!canConnect || llmMutation.isPending}
          onClick={() => {
            setError("");
            llmMutation.mutate();
          }}
        >
          Connect
        </Button>
      </div>
    </div>
  );
}
