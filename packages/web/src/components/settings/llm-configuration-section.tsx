import { ModelPicker } from "@/components/llm/model-picker";
import { type LlmConfigurationUpdate, type OpenRouterModel, api } from "@/lib/api";
import { LLM_DEFAULT_MODELS, type LlmProvider } from "@sketch/shared";
import { Button } from "@sketch/ui/components/button";
import { Card, CardContent } from "@sketch/ui/components/card";
import { Input } from "@sketch/ui/components/input";
import { Label } from "@sketch/ui/components/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@sketch/ui/components/select";
import { Skeleton } from "@sketch/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export function LlmConfigurationSection() {
  const queryClient = useQueryClient();
  const configurationQuery = useQuery({
    queryKey: ["settings", "llm"],
    queryFn: () => api.settings.llmConfiguration(),
  });
  const [provider, setProvider] = useState<LlmProvider>("anthropic");
  const [modelId, setModelId] = useState(LLM_DEFAULT_MODELS.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [awsAccessKeyId, setAwsAccessKeyId] = useState("");
  const [awsSecretAccessKey, setAwsSecretAccessKey] = useState("");
  const [awsRegion, setAwsRegion] = useState("");
  const [models, setModels] = useState<OpenRouterModel[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [customAcknowledged, setCustomAcknowledged] = useState(false);
  const [usingCustomModel, setUsingCustomModel] = useState(false);
  const [initialised, setInitialised] = useState(false);

  useEffect(() => {
    if (!configurationQuery.data || initialised) return;
    const initialProvider = configurationQuery.data.provider ?? "anthropic";
    setProvider(initialProvider);
    setModelId(configurationQuery.data.modelId ?? LLM_DEFAULT_MODELS[initialProvider]);
    setInitialised(true);
  }, [configurationQuery.data, initialised]);

  const catalogMutation = useMutation({
    mutationFn: () => api.settings.openRouterModels(apiKey.trim() || undefined),
    onSuccess: (catalog) => {
      setModels(catalog.models);
      setCatalogLoaded(true);
      const compatible = catalog.models.filter((model) => model.compatible);
      const preserveSavedModel = configuration?.provider === "openrouter" && configuration.modelId === modelId;
      if (!preserveSavedModel && !compatible.some((model) => model.id === modelId)) {
        setModelId(
          compatible.find((model) => model.id === LLM_DEFAULT_MODELS.openrouter)?.id ?? compatible[0]?.id ?? modelId,
        );
      }
      if (catalog.stale) toast.warning("OpenRouter is unavailable. Showing a cached model catalog.");
    },
  });

  const saveMutation = useMutation({
    mutationFn: (payload: LlmConfigurationUpdate) => api.settings.updateLlmConfiguration(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings", "llm"] });
      setApiKey("");
      setAwsAccessKeyId("");
      setAwsSecretAccessKey("");
      toast.success("LLM configuration saved");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const configuration = configurationQuery.data;
  const credentialAvailable = configuration?.provider === provider && configuration.credentialsConfigured;
  const requiresCatalogVerification =
    provider === "openrouter" && (configuration?.provider !== "openrouter" || apiKey.trim().length > 0);
  const canSave =
    provider === "openrouter"
      ? Boolean(
          (credentialAvailable || apiKey.trim()) &&
            modelId.trim() &&
            (usingCustomModel ? customAcknowledged : !requiresCatalogVerification || catalogLoaded),
        )
      : provider === "anthropic"
        ? Boolean(credentialAvailable || apiKey.trim())
        : Boolean(credentialAvailable || (awsAccessKeyId.trim() && awsSecretAccessKey.trim() && awsRegion.trim()));

  const save = () => {
    if (provider === "openrouter") {
      saveMutation.mutate({
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        modelId: modelId.trim(),
      });
    } else if (provider === "anthropic") {
      saveMutation.mutate({
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        modelId: modelId.trim() || LLM_DEFAULT_MODELS.anthropic,
      });
    } else {
      saveMutation.mutate({
        provider,
        ...(awsAccessKeyId.trim() ? { awsAccessKeyId: awsAccessKeyId.trim() } : {}),
        ...(awsSecretAccessKey.trim() ? { awsSecretAccessKey: awsSecretAccessKey.trim() } : {}),
        ...(awsRegion.trim() ? { awsRegion: awsRegion.trim() } : {}),
        modelId: modelId.trim() || LLM_DEFAULT_MODELS.bedrock,
      });
    }
  };

  return (
    <section>
      <p className="mb-3 text-sm font-medium text-muted-foreground">LLM Configuration</p>
      {configurationQuery.isLoading ? (
        <Skeleton className="h-56 rounded-lg" />
      ) : configuration?.readOnly ? (
        <Card className="gap-0 py-0">
          <CardContent className="p-4">
            <p className="text-sm font-medium">Managed by your Sketch provider</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {configuration.provider ?? "Unknown provider"} · {configuration.modelId ?? "Default model"}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card className="gap-0 py-0">
          <CardContent className="space-y-4 p-4">
            <p className="text-xs text-muted-foreground">
              Changes are workspace-wide and apply to subsequent agent runs. Saved credentials are never displayed.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="llm-provider">LLM provider</Label>
              <Select
                value={provider}
                onValueChange={(value) => {
                  const nextProvider = value as LlmProvider;
                  setProvider(nextProvider);
                  setModelId(LLM_DEFAULT_MODELS[nextProvider]);
                  setCatalogLoaded(false);
                  setModels([]);
                  setUsingCustomModel(false);
                  catalogMutation.reset();
                }}
              >
                <SelectTrigger id="llm-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="anthropic">Anthropic</SelectItem>
                  <SelectItem value="openrouter">OpenRouter</SelectItem>
                  <SelectItem value="bedrock">AWS Bedrock</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {provider === "bedrock" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Label htmlFor="settings-aws-access">AWS Access Key ID</Label>
                <Input
                  id="settings-aws-access"
                  value={awsAccessKeyId}
                  onChange={(event) => setAwsAccessKeyId(event.target.value)}
                  placeholder={credentialAvailable ? "Leave blank to keep saved credentials" : "AKIA..."}
                />
                <Label htmlFor="settings-aws-secret">AWS Secret Access Key</Label>
                <Input
                  id="settings-aws-secret"
                  type="password"
                  value={awsSecretAccessKey}
                  onChange={(event) => setAwsSecretAccessKey(event.target.value)}
                  placeholder={credentialAvailable ? "Leave blank to keep saved credentials" : undefined}
                />
                <Label htmlFor="settings-aws-region">AWS Region</Label>
                <Input
                  id="settings-aws-region"
                  value={awsRegion}
                  onChange={(event) => setAwsRegion(event.target.value)}
                  placeholder={credentialAvailable ? "Leave blank to keep saved region" : "us-east-1"}
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="settings-llm-api-key">
                  {provider === "openrouter" ? "OpenRouter API key" : "Anthropic API key"}
                </Label>
                <Input
                  id="settings-llm-api-key"
                  type="password"
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    setCatalogLoaded(false);
                    setModels([]);
                    setUsingCustomModel(false);
                    catalogMutation.reset();
                  }}
                  placeholder={credentialAvailable ? "Leave blank to keep saved key" : "Required"}
                  className="font-mono"
                />
              </div>
            )}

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
                  canLoad: Boolean(credentialAvailable || apiKey.trim()),
                  load: () => catalogMutation.mutate(),
                }}
              />
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="settings-model-id">Advanced model ID</Label>
                <Input
                  id="settings-model-id"
                  value={modelId}
                  onChange={(event) => setModelId(event.target.value)}
                  className="font-mono"
                />
              </div>
            )}

            <div className="flex justify-end">
              <Button size="sm" disabled={!canSave || saveMutation.isPending} onClick={save}>
                Save
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </section>
  );
}
