// The themes module's public surface: what other modules (studio) may use.
// Only domain and application are exported here; infrastructure (renderer
// pools, browsers, Postgres stores) is built in the composition root and
// passed in through the ports below.

export {
  CONTRACT_VERSION,
  THEME_FOLDERS,
  REQUIRED_FILES,
  REQUIRED_TEMPLATES,
  LAYOUT_REQUIRED_OUTPUTS,
  LOCALES,
  ALLOWED_TAGS,
  ALLOWED_FILTERS,
  SETTING_TYPES,
  FORM_TYPES,
  THEME_OBJECTS,
  LIMITS,
} from './domain/contract.ts';
export type { RequiredTemplate, Locale, FormType } from './domain/contract.ts';

export { GATE_CHECKS, RUNNER_CHECKS, PUBLISH_RECHECKS, gatePassed } from './domain/gate-types.ts';
export type { GateCheckId, GateOutcome, GateProblem, GateCheckResult, GateResult } from './domain/gate-types.ts';
export type { ThemeSource, CartSnapshot, CartSnapshotItem, CartSnapshotNotice } from './domain/render-types.ts';
export type { CartReader } from './application/storefront/ports.ts';
export { createLiveSnapshots } from './application/storefront/live-snapshot.ts';
export type { LiveEntry, LiveSnapshotReader, LiveSnapshotSink, LiveSnapshots } from './application/storefront/live-snapshot.ts';

export { GATE_OPTIONS, versionIdOf, runGate, isInfrastructureFailure } from './application/gate/run-gate.ts';
export type { BinarySniff, BinaryFile, GateTheme, GateInput, GateDeps, GateOptions } from './application/gate/types.ts';
export { createGateRecheck } from './application/gate/recheck.ts';
export type { GateRecheckDeps } from './application/gate/recheck.ts';

export { createThemePublisher } from './application/publish.ts';
export type { PublishResult, ThemePublisher, ThemePublisherDeps } from './application/publish.ts';
export { VERSION_STATUSES } from './application/publish-ports.ts';
export type {
  VersionStatus,
  ThemeVersionRecord,
  PublishTransaction,
  ThemePublishStore,
  RecheckTarget,
  RecheckResult,
  Recheck,
} from './application/publish-ports.ts';

export { createThemeVersions } from './application/save-version.ts';
export { createWorkingDraft } from './application/working-draft.ts';
export type { DraftHead, HistoryEntry, PublishHeadResult, RestoreResult, SaveOntoOptions, SaveOntoResult, WorkingDraft, WorkingDraftDeps } from './application/working-draft.ts';
export { createEditorDraft } from './application/working-draft-editor.ts';
export { ACTOR_KINDS as VERSION_ACTOR_KINDS, VERSION_SOURCES, clipSummary } from './domain/provenance.ts';
export type { Provenance, VersionActorKind, VersionSource } from './domain/provenance.ts';
export type {
  NewDraft,
  VersionHistoryRow,
  SaveVersionInput,
  SavedVersion,
  ThemeVersions,
  ThemeVersionsDeps,
  ThemeVersionStore,
} from './application/save-version.ts';

export { createThemeEditorSave } from './application/editor-save.ts';
export type { BuildJobActivity, EditorSaveResult, ThemeEditorSave, ThemeEditorSaveDeps } from './application/editor-save.ts';

export { STARTER_FONTS } from './domain/starters.ts';
export type {
  Starters,
  StarterSummary,
  StarterChoices,
  StarterLocale,
  HexColour,
  ApplyStarterInput,
  ApplyStarterResult,
} from './domain/starters.ts';
export { STARTER_THEMES } from './domain/starter-catalog.ts';
export { checkChoices, settingsFor } from './domain/starter-choices.ts';
export { createStarters } from './application/starters.ts';
export { PRESET_FILES, presetEdit } from './domain/presets.ts';
export { presetCard } from './domain/preset-look.ts';
export type { Preset, PresetLibrary } from './domain/presets.ts';
export { checkPreset } from './domain/preset-check.ts';
export { presetHistoryLine, withPreset } from './application/presets.ts';
export type { StarterCatalog, StartersDeps } from './application/starters.ts';

export { NO_BINARIES, binaryContentType } from './domain/theme-binaries.ts';
export type { ThemeBinaries } from './domain/theme-binaries.ts';
export { describeBinaries, sniffBinary } from './domain/binary-sniff.ts';
export { loadStoredTheme } from './application/stored-theme.ts';

// The theme editor (spec 13.4, 11.4.1). The working draft's save, publish and discard plug in through `ThemeEditorDraftPort`.
export { createThemeEditor } from './application/theme-editor/service.ts';
export type { ChangesView, EditorState, History, HistoryItem, PublishInput, Published, SavedDraft, StagedUpload, ThemeEditor, ThemeEditorDeps } from './application/theme-editor/service.ts';
export type {
  DraftPublishResult,
  DraftSaveInput,
  DraftSaveResult,
  DraftRestoreResult,
  EditorBuildActivity,
  EditorFacts,
  EditorHead,
  EditorHistoryEntry,
  EditorSuggested,
  EditorSuggestions,
  EditorVersion,
  EditorPreviewAddress,
  ApprovedSuggestions,
  SuggestedPage,
  SuggestedProduct,
  ThemeEditorDraftPort,
  ThemeEditorHeads,
  ThemeEditorPreviews,
} from './application/theme-editor/ports.ts';
export { createUploadStage } from './application/theme-editor/upload-stage.ts';
export type { UploadStage } from './application/theme-editor/upload-stage.ts';
export { applyEdit, checkEdit, EDITABLE_FILES } from './domain/editor/edit.ts';
export type { ApplyOptions, EditProblem, ThemeEdit } from './domain/editor/edit.ts';
export { checkThemeImage } from './domain/editor/image.ts';
