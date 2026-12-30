import { useCallback, useEffect, useRef, useState } from "react";
import {
  patchCampaign,
  getArtOwners,
  toMappedError,
  type Campaign,
  type CampaignDetailResponse,
  type CampaignWriteResponse,
} from "../api.ts";
import { ART_REQUEST_COST_COPY, type ArtOwnerChoice, type OwnerRef } from "../../core/art.ts";
import { CAMPAIGN_LIMITS } from "../../core/campaign.ts";
import type { TavolaCapabilityProps } from "../props.ts";
import { type MappedError } from "../pure.ts";
import { ErrorBox } from "../views/shared.tsx";
import {
  artDirectionLength,
  artFoundationFromCampaign,
  artFoundationOverLimit,
  buildArtSettingsPatch,
  ownerChoiceOptions,
  ownerOptionValue,
  parseOwnerOptionValue,
  type ArtFoundationDraft,
} from "./owner-draft.ts";

// Shared Art foundation for Campaign creation (Setup) and Settings:
// - Image connection (pickConnection kind "image") and clear control.
// - Bounded Art direction field.
// - Honest request/fallback cost copy and linked-art/no-image rules.
// - Real player and NPC owner link controls backed by documented
//   resources.listCharactersPage and listPersonas through GET /api/tavola/art/owners.
// These fields only save settings and links. Painting itself is a separate,
// deliberate Play action; changing these fields makes no image request.

const OWNER_PAGE_LIMIT = 100;

interface OwnerChoicesState {
  loading: boolean;
  error: string | null;
  characters: ArtOwnerChoice[];
  personas: ArtOwnerChoice[];
  charactersHasMore: boolean;
  nextOffset: number;
}

function useOwnerChoices() {
  const [state, setState] = useState<OwnerChoicesState>({
    loading: true,
    error: null,
    characters: [],
    personas: [],
    charactersHasMore: false,
    nextOffset: 0,
  });
  const [reloadTick, setReloadTick] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setState((previous) => ({ ...previous, loading: true, error: null }));
    getArtOwners({ limit: OWNER_PAGE_LIMIT, offset: 0 }, controller.signal)
      .then((page) => {
        if (cancelled) return;
        setState({
          loading: false,
          error: null,
          characters: page.characters.items,
          personas: page.personas,
          charactersHasMore: page.characters.hasMore,
          nextOffset: page.characters.offset + page.characters.items.length,
        });
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        setState((previous) => ({ ...previous, loading: false, error: mapped.message }));
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadTick]);

  const loadMore = useCallback(async () => {
    if (loadingMore || state.loading || !state.charactersHasMore) return;
    setLoadingMore(true);
    try {
      const page = await getArtOwners({
        limit: OWNER_PAGE_LIMIT,
        offset: state.nextOffset,
      });
      setState((previous) => {
        const seen = new Set(previous.characters.map((entry) => entry.id));
        const merged = [...previous.characters];
        for (const item of page.characters.items) {
          if (!seen.has(item.id)) merged.push(item);
        }
        return {
          ...previous,
          characters: merged,
          charactersHasMore: page.characters.hasMore,
          nextOffset: page.characters.offset + page.characters.items.length,
        };
      });
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      setState((previous) => ({ ...previous, error: mapped.message }));
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, state.loading, state.charactersHasMore, state.nextOffset]);

  return {
    ...state,
    loadingMore,
    loadMore,
    reload: () => setReloadTick((value) => value + 1),
  };
}

function OwnerLinkSelect({
  id,
  label,
  testId,
  value,
  onChange,
  disabled,
  characters,
  personas,
  allLoaded,
}: {
  id: string;
  label: string;
  testId: string;
  value: OwnerRef | null;
  onChange: (owner: OwnerRef | null) => void;
  disabled?: boolean;
  characters: readonly ArtOwnerChoice[];
  personas: readonly ArtOwnerChoice[];
  allLoaded?: { characters?: boolean; personas?: boolean };
}) {
  const options = ownerChoiceOptions(characters, personas, value, allLoaded);
  return (
    <div className="tavola-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        data-testid={testId}
        value={ownerOptionValue(value)}
        disabled={disabled}
        onChange={(event) => onChange(parseOwnerOptionValue(event.target.value))}
      >
        <option value="">Not linked</option>
        {options.extra ? <option value={options.extra.value}>{options.extra.label}</option> : null}
        <optgroup label="Characters">
          {options.characters.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </optgroup>
        <optgroup label="Personas">
          {options.personas.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </optgroup>
      </select>
    </div>
  );
}

export function ArtFoundationFields({
  idPrefix,
  testIdPrefix,
  value,
  onChange,
  disabled = false,
  showNpcLinks,
  introducedNpcs = [],
  onNpcLinkIntent,
  capabilityProps,
  imageNote = null,
  imageSaveAsDefault = null,
}: {
  idPrefix: string;
  testIdPrefix: string;
  value: ArtFoundationDraft;
  onChange: (next: ArtFoundationDraft) => void;
  disabled?: boolean;
  showNpcLinks: boolean;
  introducedNpcs?: readonly { id: string; label: string }[];
  onNpcLinkIntent?: (npcId: string, owner: OwnerRef | null) => void;
  capabilityProps: TavolaCapabilityProps;
  // Setup only: the image row can show that its value came from the Tavola
  // settings defaults and offer a Save as Tavola default checkbox. Campaign
  // Settings never passes these.
  imageNote?: string | null;
  imageSaveAsDefault?: {
    visible: boolean;
    checked: boolean;
    onChange: (checked: boolean) => void;
  } | null;
}) {
  const pickConnection = capabilityProps.ui?.pickConnection;
  const [picking, setPicking] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const choices = useOwnerChoices();
  const directionLength = artDirectionLength(value);
  const directionOver = artFoundationOverLimit(value);
  const controlsDisabled = disabled || picking;
  const choicesReady = !choices.loading && !choices.error;
  const allOwnersLoaded = {
    characters: choicesReady && !choices.charactersHasMore,
    personas: choicesReady,
  };

  const chooseImageConnection = async () => {
    if (typeof pickConnection !== "function" || controlsDisabled) return;
    setPicking(true);
    setPickerError(null);
    try {
      const result = await pickConnection({
        kind: "image",
        value: value.imageConnectionId,
        title: "Choose image connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const nextValue = typeof result.value === "string" && result.value ? result.value : null;
        onChange({ ...value, imageConnectionId: nextValue });
      }
    } catch {
      setPickerError("The connection picker could not open. Try again.");
    } finally {
      setPicking(false);
    }
  };

  const setNpcLink = (npcId: string, owner: OwnerRef | null) => {
    const npcLinks = { ...value.npcLinks };
    if (owner) npcLinks[npcId] = owner;
    else delete npcLinks[npcId];
    onChange({ ...value, npcLinks });
    onNpcLinkIntent?.(npcId, owner);
  };

  return (
    <div className="tavola-form" data-testid={`${testIdPrefix}-foundation`}>
      <div className="tavola-field">
        <span className="tavola-label" data-testid={`${testIdPrefix}-connection-value`}>
          {value.imageConnectionId ? "Image connection selected" : "No image connection selected"}
        </span>
        {imageNote ? (
          <p className="tavola-muted" data-testid={`${testIdPrefix}-connection-from-defaults`}>
            {imageNote}
          </p>
        ) : null}
        <p className="tavola-muted" data-testid={`${testIdPrefix}-connection-help`}>
          An image connection is only needed when you paint new art. Linked characters and personas show their
          saved sprites and avatars with no image connection and no painting cost. Choosing an image
          connection never generates anything on its own.
        </p>
        {typeof pickConnection !== "function" ? (
          <p className="tavola-notice">
            Tavola needs a newer Marinara Engine to open the shared connection picker. Update Marinara Engine
            to choose an Image connection.
          </p>
        ) : null}
        <div className="tavola-actions">
          {typeof pickConnection === "function" ? (
            <button
              type="button"
              data-testid={`${testIdPrefix}-connection-picker`}
              onClick={() => void chooseImageConnection()}
              disabled={controlsDisabled}
            >
              {picking ? "Choosing..." : "Choose image connection"}
            </button>
          ) : null}
          {value.imageConnectionId !== null ? (
            <button
              type="button"
              data-testid={`${testIdPrefix}-connection-clear`}
              onClick={() => {
                setPickerError(null);
                onChange({ ...value, imageConnectionId: null });
              }}
              disabled={controlsDisabled}
            >
              Clear image connection
            </button>
          ) : null}
        </div>
        {imageSaveAsDefault && imageSaveAsDefault.visible ? (
          <label className="tavola-muted" data-testid={`${testIdPrefix}-save-default-label`}>
            <input
              type="checkbox"
              data-testid={`${testIdPrefix}-save-default`}
              checked={imageSaveAsDefault.checked}
              disabled={controlsDisabled}
              onChange={(event) => imageSaveAsDefault.onChange(event.target.checked)}
            />{" "}
            Save as Tavola default
          </label>
        ) : null}
        {pickerError ? (
          <p className="tavola-error-text" role="alert" data-testid={`${testIdPrefix}-picker-error`}>
            {pickerError}
          </p>
        ) : null}
      </div>

      <div className="tavola-field">
        <label htmlFor={`${idPrefix}-direction`}>Art direction</label>
        <p className="tavola-muted" data-testid={`${testIdPrefix}-direction-help`}>
          Optional style and mood notes for paintings you make. Saved sprites and avatars are shown as they
          are. At most {CAMPAIGN_LIMITS.artDirectionMax} characters.
        </p>
        <textarea
          id={`${idPrefix}-direction`}
          data-testid={`${testIdPrefix}-direction`}
          rows={3}
          value={value.artDirection}
          disabled={disabled}
          aria-invalid={directionOver || undefined}
          onChange={(event) => onChange({ ...value, artDirection: event.target.value })}
        />
        {directionLength >= CAMPAIGN_LIMITS.artDirectionMax * 0.8 ? (
          <p className="tavola-muted" data-testid={`${testIdPrefix}-direction-count`}>
            {directionLength} / {CAMPAIGN_LIMITS.artDirectionMax}
          </p>
        ) : null}
        {directionOver ? (
          <p className="tavola-error-text" data-testid={`${testIdPrefix}-direction-over`}>
            Art direction can have at most {CAMPAIGN_LIMITS.artDirectionMax} characters.
          </p>
        ) : null}
      </div>

      <p className="tavola-muted" data-testid={`${testIdPrefix}-cost-copy`}>
        Cost per painting: {ART_REQUEST_COST_COPY}. Leaving or reloading cannot cancel a request already sent.
        Paint original or linked portraits and people-free place art from Play when you choose.
      </p>
      <p className="tavola-muted" data-testid={`${testIdPrefix}-no-art-copy`}>
        People without linked or painted art show their names with no portrait and never initials.
      </p>

      {choices.loading ? (
        <p className="tavola-muted" data-testid={`${testIdPrefix}-owners-loading`}>
          Loading character and persona choices.
        </p>
      ) : null}
      {choices.error ? (
        <div className="tavola-notice" data-testid={`${testIdPrefix}-owners-error`}>
          <p>Character and persona choices could not be loaded. {choices.error}</p>
          <button type="button" onClick={choices.reload} disabled={disabled}>
            Retry choices
          </button>
        </div>
      ) : null}

      <OwnerLinkSelect
        id={`${idPrefix}-player-owner`}
        label="Your portrait link"
        testId={`${testIdPrefix}-player-owner`}
        value={value.playerOwner}
        onChange={(playerOwner) => onChange({ ...value, playerOwner })}
        disabled={disabled || choices.loading}
        characters={choices.characters}
        personas={choices.personas}
        allLoaded={allOwnersLoaded}
      />

      {showNpcLinks ? (
        <div className="tavola-form" data-testid={`${testIdPrefix}-npc-links`}>
          <span className="tavola-label">People you have met</span>
          <p className="tavola-muted">
            Link someone you have met to a library character or persona for their saved picture. Leave someone
            unlinked to keep them as words only.
          </p>
          {introducedNpcs.length === 0 ? (
            <p className="tavola-muted" data-testid={`${testIdPrefix}-npc-empty`}>
              No people have been introduced yet.
            </p>
          ) : (
            introducedNpcs.map((npc) => (
              <div key={npc.id} data-npc-id={npc.id} data-testid={`${testIdPrefix}-npc-row`}>
                <OwnerLinkSelect
                  id={`${idPrefix}-npc-${npc.id.replace(/[^a-zA-Z0-9_-]/gu, "-")}`}
                  label={npc.label}
                  testId={`${testIdPrefix}-npc-select`}
                  value={value.npcLinks[npc.id] ?? null}
                  onChange={(owner) => setNpcLink(npc.id, owner)}
                  disabled={disabled || choices.loading}
                  characters={choices.characters}
                  personas={choices.personas}
                  allLoaded={allOwnersLoaded}
                />
              </div>
            ))
          )}
        </div>
      ) : (
        <p className="tavola-muted" data-testid={`${testIdPrefix}-npc-creation-note`}>
          After people are introduced in the story, you can link their portraits in Settings. Unlinked people
          stay valid and show no portrait.
        </p>
      )}

      {choices.charactersHasMore ? (
        <div className="tavola-actions">
          <button
            type="button"
            data-testid={`${testIdPrefix}-owners-load-more`}
            onClick={() => void choices.loadMore()}
            disabled={disabled || choices.loadingMore}
          >
            {choices.loadingMore ? "Loading..." : "Load more characters"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ArtFoundationSettingsCard({
  campaign,
  revision,
  introducedNpcs,
  capabilityProps,
  onCampaignUpdated,
  onRefreshCampaign,
  onAnnounce,
}: {
  campaign: Campaign;
  revision: number;
  introducedNpcs: readonly { id: string; label: string }[];
  capabilityProps: TavolaCapabilityProps;
  onCampaignUpdated: (response: CampaignWriteResponse) => void;
  onRefreshCampaign: () => Promise<CampaignDetailResponse | null>;
  onAnnounce: (message: string) => void;
}) {
  const [draft, setDraft] = useState<ArtFoundationDraft>(() => artFoundationFromCampaign(campaign));
  // Explicit per-key NPC link edits since last saved/discarded state. Survives a
  // dirty head move or correction that changes which NPCs public links show.
  const [npcLinkEdits, setNpcLinkEdits] = useState<Record<string, OwnerRef | null>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<MappedError | null>(null);
  const [conflictText, setConflictText] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Live refs and edit sequence keep async saves and passive effects from
  // overwriting edits made after a request started or before an effect ran.
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const editSeqRef = useRef(0);

  useEffect(() => {
    dirtyRef.current = false;
    savingRef.current = false;
    editSeqRef.current += 1;
    setDraft(artFoundationFromCampaign(campaign));
    setNpcLinkEdits({});
    setDirty(false);
    setSaveError(null);
    setConflictText(null);
    setNotice(null);
    // Only reset the staged form when switching campaigns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign.id]);

  useEffect(() => {
    if (!dirtyRef.current && !savingRef.current) {
      setDraft(artFoundationFromCampaign(campaign));
      setNpcLinkEdits({});
    }
    // Sync external updates only while the player has no unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign]);

  const update = (next: ArtFoundationDraft) => {
    dirtyRef.current = true;
    editSeqRef.current += 1;
    setDraft(next);
    setDirty(true);
    setSaveError(null);
    setConflictText(null);
    setNotice(null);
  };

  const overLimit = artFoundationOverLimit(draft);
  const busy = saving || overLimit;

  const save = async () => {
    if (savingRef.current || overLimit) return;
    const seqAtStart = editSeqRef.current;
    setSaveError(null);
    setConflictText(null);
    setNotice(null);
    const { patch, changeCount } = buildArtSettingsPatch(campaign, revision, draft, { npcLinkEdits });
    if (changeCount === 0) {
      if (editSeqRef.current === seqAtStart) {
        dirtyRef.current = false;
        setDirty(false);
      }
      setNotice("No changes to save.");
      onAnnounce("No art changes to save.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await patchCampaign(campaign.id, patch);
      onCampaignUpdated(response);
      if (editSeqRef.current === seqAtStart) {
        setDraft(artFoundationFromCampaign(response.campaign));
        setNpcLinkEdits({});
        dirtyRef.current = false;
        setDirty(false);
        setNotice("Art settings and links saved.");
        onAnnounce("Art settings and links saved.");
      } else {
        setNotice("Saved earlier changes. Newer edits are still unsaved.");
        onAnnounce("Earlier art changes saved. Newer art edits are still unsaved.");
      }
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        const kept = "Your art settings and link selections are kept and were not saved.";
        const refreshed = await onRefreshCampaign();
        if (refreshed) {
          setConflictText(
            `${kept} The latest saved campaign is loaded. Select Save art settings to try again.`,
          );
          onAnnounce(
            `This campaign changed elsewhere. Reloaded the latest campaign. Your art edits are kept.`,
          );
        } else {
          setConflictText(`${kept} The latest campaign could not be reloaded.`);
          onAnnounce("This campaign changed elsewhere. The latest campaign could not be reloaded.");
        }
      } else {
        setSaveError(mapped);
        onAnnounce("Art settings were not saved.");
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const discard = () => {
    if (savingRef.current) return;
    editSeqRef.current += 1;
    dirtyRef.current = false;
    setDraft(artFoundationFromCampaign(campaign));
    setNpcLinkEdits({});
    setDirty(false);
    setSaveError(null);
    setConflictText(null);
    setNotice(null);
    onAnnounce("Art setting edits discarded.");
  };

  return (
    <section
      className="tavola-card"
      aria-labelledby="tavola-settings-art-heading"
      data-testid="settings-art-card"
    >
      <h4 id="tavola-settings-art-heading">Art and portraits</h4>
      <p className="tavola-muted" data-testid="settings-art-intro-copy">
        Portraits come from linked characters and personas. Settings here apply to this campaign on every
        device.
      </p>
      {conflictText ? (
        <div className="tavola-notice tavola-conflict" data-testid="settings-art-conflict">
          <p className="tavola-error-title">This campaign changed elsewhere</p>
          <p>{conflictText}</p>
        </div>
      ) : null}
      {saveError ? (
        <ErrorBox
          title="Could not save the art settings"
          error={saveError}
          testId="settings-art-error"
          reason={saveError.code ?? saveError.kind}
        />
      ) : null}
      <ArtFoundationFields
        idPrefix="tavola-settings-art"
        testIdPrefix="settings-art"
        value={draft}
        onChange={update}
        disabled={saving}
        showNpcLinks
        introducedNpcs={introducedNpcs}
        onNpcLinkIntent={(npcId, owner) => {
          setNpcLinkEdits((previous) => ({ ...previous, [npcId]: owner }));
        }}
        capabilityProps={capabilityProps}
      />
      <div className="tavola-actions">
        <button
          type="button"
          className="tavola-primary"
          data-testid="settings-art-save"
          onClick={() => void save()}
          disabled={busy}
        >
          {saving ? "Saving..." : "Save art settings"}
        </button>
        {dirty ? (
          <button type="button" data-testid="settings-art-discard" onClick={discard} disabled={saving}>
            Discard art edits
          </button>
        ) : null}
      </div>
      {notice ? (
        <p className="tavola-muted" data-testid="settings-art-notice">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
