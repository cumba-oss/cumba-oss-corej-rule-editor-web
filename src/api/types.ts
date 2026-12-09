import type { components } from "./schema";

/**
 * Friendly aliases over the generated OpenAPI component schemas. The `T` suffix avoids clashing
 * with value identifiers and signals "type". These are the only API DTO names the rest of the
 * app should reference — the raw `components["schemas"][...]` indirection stays in this file.
 */
type Schemas = components["schemas"];

export type ServiceInfoT = Schemas["ServiceInfo"];
export type RepositoryInfoT = Schemas["RepositoryInfo"];
export type SessionInfoT = Schemas["SessionInfo"];
export type CsrfInfoT = Schemas["CsrfInfo"];
export type StatusT = Schemas["Status"];
export type ChangedFileT = Schemas["ChangedFile"];
export type UnpushedInfoT = Schemas["UnpushedInfo"];
export type CommitInfoT = Schemas["CommitInfo"];
export type BranchesT = Schemas["Branches"];
export type BranchInfoT = Schemas["BranchInfo"];
/** A tag of the repository, at the commit it peels to: reviewable like a branch, never writable. */
export type TagInfoT = Schemas["TagInfo"];
/** Whether the session looks at a branch or at a tag. */
export type RefKindT = NonNullable<StatusT["refKind"]>;
/** The notice of a workspace the server removed (eviction for another author, or retention). */
export type WorkspaceNoticeT = Schemas["WorkspaceNotice"];
export type UpdatedT = Schemas["Updated"];
export type CommittedT = Schemas["Committed"];
export type DiscardedT = Schemas["Discarded"];
export type PushedT = Schemas["Pushed"];
export type DirectoryT = Schemas["Directory"];
export type TreeEntryT = Schemas["TreeEntry"];
export type FileContentT = Schemas["FileContent"];
export type WrittenT = Schemas["Written"];
export type RuleTemplateT = Schemas["RuleTemplate"];
export type StrippedT = Schemas["Stripped"];
export type ExplorerTreeT = Schemas["ExplorerTree"];
export type FamilyT = Schemas["Family"];
export type RuleT = Schemas["Rule"];
export type SearchT = Schemas["Search"];
export type HitT = Schemas["Hit"];

/** The session's mode: the server enforces it, the UI only hides what a mode may not do. */
export type AccessModeT = NonNullable<SessionInfoT["mode"]>;

/**
 * Who looks at the editor: a visitor without a session (anonymous read of the default branch,
 * read-only — PLAN-feature-rule-editor-anonymous-read-ui.md ANR-Q1), or a logged-in session.
 */
export type Viewer = { kind: "anonymous" } | { kind: "session"; session: SessionInfoT };

// ---- the engine (phase 3) -----------------------------------------------------------------

export type EngineInfoT = Schemas["EngineInfo"];
export type AnalysedT = Schemas["Analysed"];
export type AnalysisT = Schemas["Analysis"];
/** A dataset joined via `Match_Datasets`, with the variables it brings (qualified `<name>.<VAR>`). */
export type JoinedDatasetT = NonNullable<AnalysisT["joined"]>[number];
export type DiagnosticT = Schemas["Diagnostic"];
export type RangeT = Schemas["Range"];
export type DerivedT = Schemas["Derived"];
export type OutputVariablesT = Schemas["OutputVariables"];
export type ScopeT = Schemas["Scope"];
export type ScopeDatasetT = Schemas["ScopeDataset"];
export type LegScopeT = Schemas["LegScope"];
export type VariableT = Schemas["Variable"];
export type VariableRefT = Schemas["VariableRef"];
export type FunctionsT = Schemas["Functions"];
export type FunctionInfoT = Schemas["FunctionInfo"];
export type FunctionParameterT = Schemas["FunctionParameter"];
export type DirectivesT = Schemas["Directives"];
/** One `.cdt` scenario directive: the engine's name, the rule guide's syntax and help. */
export type DirectiveInfoT = Schemas["DirectiveInfo"];
export type CodelistLookupT = Schemas["CodelistLookup"];
export type CodelistHitT = Schemas["CodelistHit"];
export type CodelistTermT = Schemas["CodelistTerm"];
export type ScenariosT = Schemas["Scenarios"];
export type SuiteT = Schemas["Suite"];
export type ScenarioT = Schemas["Scenario"];
export type RelatedT = Schemas["Related"];
export type RelatedRuleT = Schemas["RelatedRule"];
export type ParsedT = Schemas["Parsed"];
export type DatasetT = Schemas["Dataset"];
export type ColumnT = Schemas["Column"];
export type DirectiveT = Schemas["Directive"];
export type CdtTextT = Schemas["CdtText"];
export type RunResultT = Schemas["RunResult"];
export type RunReportT = Schemas["RunReport"];
export type FindingT = Schemas["Finding"];
export type ResultT = Schemas["Result"];
export type ExpectationsT = Schemas["Expectations"];

// ---- packages (PLAN-feature-rule-editor-packaging) ----------------------------------------

export type PackagesT = Schemas["Packages"];
export type PackageInfoT = Schemas["PackageInfo"];
export type PackageRefT = Schemas["PackageRef"];
export type DeclaredStandardT = Schemas["DeclaredStandard"];
/** One standard's entry of `rules-src/package-standards.json`, as the wizard edits it. */
export type StandardsEntryT = Schemas["StandardsEntry"];
export type StandardsWrittenT = Schemas["StandardsWritten"];

/**
 * The `X-Export-Report` header of a successful export (rest `Dtos.ExportSummary`, referenced by
 * the header's schema): the zip's packages and rules, the selected packages the release shape
 * left out, the parked rules and the rules with a load error of their own (lists capped at 50 by
 * the server, the counts exact). Every field is required here: {@link parseExportReport} fills a
 * missing one.
 */
export type ExportReportT = Required<Schemas["ExportSummary"]>;

type ProblemS = Schemas["Problem"];
/**
 * One problem of a `400 PACKAGE_INVALID` (rest `ExportReport.Problem`, schema `Problem` of
 * `ExportRefusal`), read defensively by `packageProblemsOf`: a code and a message always, the
 * rule and the file when the problem names them.
 */
export type PackageProblemT = Required<Pick<ProblemS, "code" | "message">> & {
  ruleId: NonNullable<ProblemS["ruleId"]> | null;
  file: NonNullable<ProblemS["file"]> | null;
};
