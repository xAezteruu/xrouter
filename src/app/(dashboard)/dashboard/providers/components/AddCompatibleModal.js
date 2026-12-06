"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Badge, Button, Input, Modal, Select } from "@/shared/components";
import ProviderLogoField from "@/shared/components/ProviderLogoField";

const VARIANT_CONFIG = {
  openai: {
    title: "Add OpenAI Compatible",
    type: "openai-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    namePlaceholder: "OpenAI Compatible (Prod)",
    prefixPlaceholder: "oc-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your OpenAI-compatible API.",
    modelIdPlaceholder: "e.g. gpt-4, claude-3-opus",
    errorLabel: "OpenAI Compatible",
    hasApiType: true,
  },
  anthropic: {
    title: "Add Anthropic Compatible",
    type: "anthropic-compatible",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    namePlaceholder: "Anthropic Compatible (Prod)",
    prefixPlaceholder: "ac-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your Anthropic-compatible API. The system will append /messages.",
    modelIdPlaceholder: "e.g. claude-3-opus",
    errorLabel: "Anthropic Compatible",
    hasApiType: false,
  },
  moonshot: {
    title: "Add MoonshotAI Compatible",
    type: "openai-compatible",
    defaultBaseUrl: "https://api.moonshot.ai/v1",
    namePlaceholder: "MoonshotAI Compatible (Prod)",
    prefixPlaceholder: "mk-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your MoonshotAI (Kimi) OpenAI-compatible API. Docs: platform.kimi.ai",
    modelIdPlaceholder: "e.g. kimi-k2.6, moonshot-v1-8k",
    errorLabel: "MoonshotAI Compatible",
    hasApiType: true,
  },
};

const API_TYPE_OPTIONS = [
  { value: "chat", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
];

function AddCompatibleModal({ variant, isOpen, onClose, onCreated }) {
  const config = VARIANT_CONFIG[variant];
  const initialFormData = () => ({
    name: "",
    prefix: "",
    ...(config.hasApiType ? { apiType: "chat" } : {}),
    baseUrl: config.defaultBaseUrl,
    logo: "",
  });

  const [formData, setFormData] = useState(initialFormData);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  // Model discovery flow: fetch /models first, then let the user pick which
  // models to import together with the node + API key in one shot.
  const [step, setStep] = useState("form"); // "form" | "models"
  const [fetchedModels, setFetchedModels] = useState(null); // [{id, name}]
  const [selectedModels, setSelectedModels] = useState(() => new Set());
  const [modelSearch, setModelSearch] = useState("");

  const resetDiscovery = () => {
    setStep("form");
    setFetchedModels(null);
    setSelectedModels(new Set());
    setModelSearch("");
    setValidationResult(null);
    setSubmitError("");
  };

  // openai: reset baseUrl when apiType changes; every (re)open resets the
  // discovery state so stale fetch results never leak between sessions.
  useEffect(() => {
    if (config.hasApiType) {
      setFormData((prev) => ({ ...prev, baseUrl: config.defaultBaseUrl }));
    }
  }, [config.hasApiType ? formData.apiType : isOpen]);

  useEffect(() => {
    if (isOpen) {
      resetDiscovery();
      setCheckKey("");
      setCheckModelId("");
    }
  }, [isOpen]);

  const isFormValid =
    formData.name.trim() && formData.prefix.trim() && formData.baseUrl.trim();

  const handleSubmit = async () => {
    if (!isFormValid) return;
    setSubmitError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/provider-nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name,
          prefix: formData.prefix,
          ...(config.hasApiType ? { apiType: formData.apiType } : {}),
          baseUrl: formData.baseUrl,
          type: config.type,
          brand: variant || undefined,
          logo: formData.logo,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitError(data?.error || `Failed to create ${config.errorLabel} node`);
        return;
      }

      const node = data.node;
      const selected = Array.from(selectedModels).filter((id) =>
        fetchedModels?.some((m) => m.id === id)
      );
      const warnings = [];

      // Import the API key as the node's first connection (key pool).
      if (checkKey.trim()) {
        try {
          const keyRes = await fetch("/api/providers", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              provider: node.id,
              apiKey: checkKey.trim(),
              name: formData.name.trim(),
              defaultModel: selected[0] || undefined,
              testStatus: validationResult?.valid ? "active" : "unknown",
            }),
          });
          if (!keyRes.ok) {
            const errData = await keyRes.json().catch(() => ({}));
            warnings.push(`API key import failed: ${errData?.error || keyRes.status}`);
          }
        } catch {
          warnings.push("API key import failed: network error");
        }
      }

      // Batch-import the selected models onto the new node.
      if (selected.length > 0) {
        try {
          const modelRes = await fetch("/api/models/custom", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              providerAlias: node.id,
              models: selected.map((id) => ({ id, type: "llm" })),
            }),
          });
          if (!modelRes.ok) {
            warnings.push(`Model import failed (${modelRes.status})`);
          }
        } catch {
          warnings.push("Model import failed: network error");
        }
      }

      if (warnings.length > 0) {
        // The node exists but a follow-up step failed — surface it, then let
        // the user fix the key/models on the node page instead of retrying
        // creation (which would hit the duplicate-prefix 409).
        alert(`${config.errorLabel} node created, but:\n- ${warnings.join("\n- ")}`);
      }

      onCreated(node);
      setFormData(initialFormData());
      setCheckKey("");
      setCheckModelId("");
      resetDiscovery();
    } catch (error) {
      console.log(`Error creating ${config.errorLabel} node:`, error);
      setSubmitError(error?.message || "Network error while creating node");
    } finally {
      setSubmitting(false);
    }
  };

  const handleFetchModels = async () => {
    if (!checkKey || validating || !formData.baseUrl.trim()) return;
    setValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch("/api/provider-nodes/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: formData.baseUrl,
          apiKey: checkKey,
          type: config.type,
        }),
      });
      const data = await res.json().catch(() => ({ valid: false, error: "Invalid response" }));
      if (data.valid && data.models?.length > 0) {
        setFetchedModels(data.models);
        setSelectedModels(new Set(data.models.map((m) => m.id)));
        setModelSearch("");
        setValidationResult({ valid: true, count: data.models.length });
        setStep("models");
      } else if (data.valid) {
        setFetchedModels([]);
        setValidationResult({ valid: true, count: 0 });
      } else if (data.status === 404 && checkModelId.trim()) {
        // Upstream has no /models endpoint — fall back to chat validation so
        // the key can still be confirmed before import.
        await handleValidate();
      } else {
        setValidationResult({ valid: false, error: data.error || "Failed to fetch models" });
      }
    } catch {
      setValidationResult({ valid: false, error: "Network error" });
    } finally {
      setValidating(false);
    }
  };

  const handleValidate = async () => {
    try {
      const res = await fetch("/api/provider-nodes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: formData.baseUrl,
          apiKey: checkKey,
          type: config.type,
          modelId: checkModelId.trim() || undefined,
        }),
      });
      const data = await res.json();
      setValidationResult(data);
    } catch {
      setValidationResult({ valid: false, error: "Network error" });
    }
  };

  const toggleModel = (id) => {
    setSelectedModels((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredModels = (fetchedModels || []).filter((m) => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return true;
    return m.id.toLowerCase().includes(q) || (m.name || "").toLowerCase().includes(q);
  });

  const allFilteredSelected =
    filteredModels.length > 0 &&
    filteredModels.every((m) => selectedModels.has(m.id));

  const toggleAllFiltered = () => {
    setSelectedModels((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredModels.forEach((m) => next.delete(m.id));
      } else {
        filteredModels.forEach((m) => next.add(m.id));
      }
      return next;
    });
  };

  const renderValidationResult = () => {
    if (!validationResult) return null;
    const { valid, error, method, count } = validationResult;
    if (valid) {
      return (
        <>
          <Badge variant="success">Valid</Badge>
          {typeof count === "number" && (
            <span className="text-sm text-text-muted">{count} models found</span>
          )}
          {method === "chat" && (
            <span className="text-sm text-text-muted">(via inference test)</span>
          )}
        </>
      );
    }
    return (
      <div className="flex flex-col gap-1">
        <Badge variant="error">Invalid</Badge>
        {error && <span className="text-sm text-danger">{error}</span>}
      </div>
    );
  };

  const renderModelPicker = () => (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">
          Select models to import{" "}
          <span className="text-text-muted">({selectedModels.size}/{fetchedModels?.length || 0})</span>
        </p>
        <button
          type="button"
          onClick={toggleAllFiltered}
          className="text-xs text-primary hover:underline disabled:opacity-50"
          disabled={filteredModels.length === 0}
        >
          {allFilteredSelected ? "Deselect shown" : "Select all shown"}
        </button>
      </div>
      <Input
        label=""
        value={modelSearch}
        onChange={(e) => setModelSearch(e.target.value)}
        placeholder="Search models..."
      />
      <div className="flex flex-col gap-1 max-h-64 overflow-y-auto rounded-md border border-border p-1">
        {filteredModels.length === 0 ? (
          <p className="text-xs text-text-muted p-2">No models match the search.</p>
        ) : (
          filteredModels.map((m) => (
            <label
              key={m.id}
              className="flex items-center gap-2.5 px-2 py-1.5 rounded hover:bg-sidebar/50 cursor-pointer"
            >
              <input
                type="checkbox"
                className="size-4 accent-primary shrink-0"
                checked={selectedModels.has(m.id)}
                onChange={() => toggleModel(m.id)}
              />
              <span className="text-sm truncate flex-1" title={m.id}>{m.id}</span>
              {m.name && m.name !== m.id && (
                <span className="text-xs text-text-muted truncate max-w-[40%]">{m.name}</span>
              )}
            </label>
          ))
        )}
      </div>
      {submitError && (
        <div role="alert" className="flex items-center gap-2 p-2.5 rounded-md bg-danger/10 border border-danger/30 text-danger text-xs">
          <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
          <span>{submitError}</span>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Button
          onClick={handleSubmit}
          fullWidth
          disabled={!isFormValid || submitting}
        >
          {submitting
            ? "Creating..."
            : selectedModels.size > 0
              ? `Create & Import (${selectedModels.size} models)`
              : "Create"}
        </Button>
        <Button
          onClick={() => setStep("form")}
          variant="ghost"
          fullWidth
          disabled={submitting}
        >
          Back
        </Button>
      </div>
    </div>
  );

  const renderForm = () => (
    <div className="flex flex-col gap-4">
      <ProviderLogoField
        logo={formData.logo}
        onChange={(next) => setFormData({ ...formData, logo: next })}
      />
      <Input
        label="Name"
        value={formData.name}
        onChange={(e) => setFormData({ ...formData, name: e.target.value })}
        placeholder={config.namePlaceholder}
        hint="A friendly label for this node"
      />
      <Input
        label="Prefix"
        value={formData.prefix}
        onChange={(e) => {
          setFormData({ ...formData, prefix: e.target.value });
          setSubmitError("");
        }}
        placeholder={config.prefixPlaceholder}
        hint="The provider prefix used in model IDs"
      />
      {config.hasApiType && (
        <Select
          label="API Type"
          options={API_TYPE_OPTIONS}
          value={formData.apiType}
          onChange={(e) => setFormData({ ...formData, apiType: e.target.value })}
        />
      )}
      <Input
        label="Base URL"
        value={formData.baseUrl}
        onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
        placeholder={config.defaultBaseUrl}
        hint={config.baseUrlHint}
      />
      <Input
        label="API Key (auto-imported)"
        type="password"
        value={checkKey}
        onChange={(e) => setCheckKey(e.target.value)}
        hint="Fetched models + this key are imported with the node — no second step needed."
      />
      <Input
        label="Model ID (optional)"
        value={checkModelId}
        onChange={(e) => setCheckModelId(e.target.value)}
        placeholder={config.modelIdPlaceholder}
        hint="If provider lacks /models endpoint, enter a model ID to validate via chat/completions instead."
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button
          onClick={handleFetchModels}
          disabled={!checkKey || validating || !formData.baseUrl.trim()}
          variant="secondary"
          className="w-full sm:w-auto"
        >
          {validating ? "Fetching..." : "Fetch Models"}
        </Button>
        {renderValidationResult()}
      </div>
      {submitError && (
        <div role="alert" className="flex items-center gap-2 p-2.5 rounded-md bg-danger/10 border border-danger/30 text-danger text-xs">
          <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
          <span>{submitError}</span>
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          onClick={handleSubmit}
          fullWidth
          disabled={!isFormValid || submitting}
        >
          {submitting
            ? "Creating..."
            : checkKey.trim()
              ? "Create & Import Key"
              : "Create"}
        </Button>
        <Button onClick={onClose} variant="ghost" fullWidth>
          Cancel
        </Button>
      </div>
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      title={step === "models" ? `${config.title} — Import Models` : config.title}
      onClose={onClose}
    >
      {step === "models" ? renderModelPicker() : renderForm()}
    </Modal>
  );
}

AddCompatibleModal.propTypes = {
  variant: PropTypes.oneOf(["openai", "anthropic", "moonshot"]).isRequired,
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func.isRequired,
};

export default AddCompatibleModal;
