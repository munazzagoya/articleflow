import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { articleApi, getApiErrorMessage } from "./api.js";
import { parseArticleMarkdown } from "./articlePresentation.js";

function Icon({ name, size = 18 }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  };

  if (name === "plus") {
    return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>;
  }
  if (name === "clock") {
    return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
  }
  if (name === "file") {
    return <svg {...common}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h8" /></svg>;
  }
  if (name === "arrow") {
    return <svg {...common}><path d="M12 19V5M5 12l7-7 7 7" /></svg>;
  }
  return <svg {...common}><path d="M12 3v2M12 19v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M3 12h2m14 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" /></svg>;
}

function MarkdownContent({ children }) {
  return (
    <div className="markdown-content">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children: linkText, ...props }) => (
            <a {...props} target="_blank" rel="noreferrer noopener">
              {linkText}
            </a>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

function ArticleContent({ children }) {
  const { title, body } = parseArticleMarkdown(children);
  return (
    <div className="article-reading-view">
      {title && <h1 className="article-reading-view__title">{title}</h1>}
      <MarkdownContent>{body}</MarkdownContent>
    </div>
  );
}

function Message({ message, onOpenArticle }) {
  const isUser = message.role === "user";
  return (
    <article className={`message message--${isUser ? "user" : "assistant"}`}>
      {!isUser && (
        <div className="message__avatar" aria-hidden="true">
          <span>A</span>
        </div>
      )}
      <div className="message__body">
        <div className="message__meta">
          <span>{isUser ? "You" : "ArticleFlow"}</span>
          {message.status && (
            <span className={`validation-pill validation-pill--${message.status.toLowerCase()}`}>
              {message.status === "SUCCEEDED" ? "Completed" : message.status.toLowerCase()}
            </span>
          )}
        </div>
        <div className={`message__content ${isUser ? "message__content--user" : ""}`}>
          {message.content
            ? isUser
              ? <p>{message.content}</p>
              : message.articleId
                ? <ArticleContent>{message.content}</ArticleContent>
                : <MarkdownContent>{message.content}</MarkdownContent>
            : <p className="message__empty">No article content was returned.</p>}
        </div>
        {!isUser && message.validationReport && (
          <details className="validation-details">
            <summary>
              Validation report
              {message.validationReport.summary && (
                <span>
                  {" · "}{message.validationReport.summary.passed ?? 0} passed
                  {", "}{message.validationReport.summary.failed ?? 0} failed
                  {", "}{message.validationReport.summary.unverified ?? 0} unverified
                </span>
              )}
            </summary>
            <ul>
              {(message.validationReport.checks ?? []).map((check, index) => (
                <li key={`${check.requirement}-${index}`}>
                  <span className={`check-status check-status--${check.status}`}>
                    {check.status}
                  </span>
                  {" "}{check.requirement}
                  {check.message ? ` — ${check.message}` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
        {!isUser && message.requiresHumanReview && (
          <p className="composer-note" role="status">
            Local test draft — human review required. External research, citations, and keyword-volume data are unverified.
          </p>
        )}
        {!isUser && message.articleId && onOpenArticle && (
          <button
            className="text-button"
            type="button"
            onClick={() => onOpenArticle(message.articleId)}
          >
            Open saved article
          </button>
        )}
      </div>
    </article>
  );
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

const ARTICLE_STAGES = [
  { name: "Research", stage: "RESEARCH", implemented: true },
  { name: "Evidence", stage: "EVIDENCE", implemented: true },
  { name: "SEO Outline", stage: "OUTLINE", implemented: true },
  { name: "Article Draft", stage: "DRAFT", implemented: true },
  { name: "Validation", stage: "VALIDATION", implemented: true },
  { name: "Revision", stage: "REVISION", implemented: false },
  { name: "Final Export", stage: "FINALIZATION", implemented: false },
];

const stageForWorkflow = (stage) => stage === "RESEARCH_APPROVAL" ? "RESEARCH" : stage === "REVISION" ? "VALIDATION" : stage === "FINALIZATION" ? "REVISION" : stage;

function WorkflowProgress({ workflow, selectedStage, onSelect }) {
  const persistedIndex = workflow
    ? workflow.currentStage === "RESEARCH_APPROVAL"
      ? 0
      : ARTICLE_STAGES.findIndex(({ stage }) => stage === workflow.currentStage)
    : 0;
  const currentIndex = persistedIndex >= 0 && ARTICLE_STAGES[persistedIndex]?.implemented
    ? persistedIndex
    : -1;
  return (
    <ol aria-label="Article workflow progress" className="article-workflow-progress">
      {ARTICLE_STAGES.map(({ name, stage, implemented }, index) => {
        const backendStatus = workflow?.stages?.find((item) => item.stage === stage)?.status;
        const status = !implemented
          ? "Not implemented"
          : backendStatus === "COMPLETED" || (currentIndex >= 0 && index < currentIndex)
            ? "Completed"
            : backendStatus === "RUNNING" || (workflow && index === currentIndex)
              ? "Active"
              : "Ready";
        const canOpen = implemented && (status === "Completed" || status === "Active" || (!workflow && index === 0));
        return (
          <li key={stage} className={`article-workflow-progress__item article-workflow-progress__item--${status.toLowerCase().replaceAll(" ", "-")}`} aria-current={workflow && index === currentIndex ? "step" : undefined}>
            <button type="button" className="article-workflow-progress__button" disabled={!canOpen} onClick={() => onSelect?.(stage)} aria-label={`${name}, ${status}${canOpen ? ", open review" : ""}`}>
              <span className="article-workflow-progress__number">{index + 1}</span>
              <span className="article-workflow-progress__name">{name}</span>
              <small>{status}</small>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export default function App() {
  const [health, setHealth] = useState({ state: "checking", message: "Connecting to ArticleFlow" });
  const [auth, setAuth] = useState({
    loading: true,
    user: null,
    csrfToken: null,
    registrationEnabled: false,
  });
  const [authMode, setAuthMode] = useState("login");
  const [authForm, setAuthForm] = useState({ email: "", password: "" });
  const [authError, setAuthError] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [generationStatus, setGenerationStatus] = useState({
    generationEnabled: false,
    docxExportEnabled: false,
    generationMessage: "Checking AI generation configuration.",
  });
  const [keyword, setKeyword] = useState("");
  const [creationMode, setCreationMode] = useState(
    import.meta.env?.VITE_STAGED_RESEARCH_UI_ENABLED === "true" ? "staged" : "legacy",
  );

  // Stage 1 research
  const [researchWorkflow, setResearchWorkflow] = useState(null);
  const [workflowViewStage, setWorkflowViewStage] = useState("RESEARCH");
  const [researchDraft, setResearchDraft] = useState(null);
  const [researchSourceText, setResearchSourceText] = useState("");
  const [researchRevisionInstruction, setResearchRevisionInstruction] = useState("");
  const [researchLoading, setResearchLoading] = useState(false);
  const [researchError, setResearchError] = useState("");
  const [researchApproved, setResearchApproved] = useState(false);
  const researchRequestRef = useRef(false);
  const [evidenceArtifact, setEvidenceArtifact] = useState(null);
  const [evidenceHistory, setEvidenceHistory] = useState([]);
  const [evidenceSources, setEvidenceSources] = useState([]);
  const [evidenceClaims, setEvidenceClaims] = useState([]);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState("");
  const evidenceRequestRef = useRef(false);
  const evidenceSaveKeyRef = useRef(null);
  const [outlineArtifact, setOutlineArtifact] = useState(null);
  const [outlineHistory, setOutlineHistory] = useState([]);
  const [outlineApproval, setOutlineApproval] = useState(null);
  const [outlineSupportingEvidence, setOutlineSupportingEvidence] = useState([]);
  const [outlineJson, setOutlineJson] = useState("");
  const [outlineRevisionInstruction, setOutlineRevisionInstruction] = useState("");
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [outlineError, setOutlineError] = useState("");
  const outlineRequestRef = useRef(false);
  const outlineRequestKeyRef = useRef(null);
  const [draftArtifact, setDraftArtifact] = useState(null);
  const [draftHistory, setDraftHistory] = useState([]);
  const [draftApproval, setDraftApproval] = useState(null);
  const [draftMarkdown, setDraftMarkdown] = useState("");
  const [draftRevisionInstruction, setDraftRevisionInstruction] = useState("");
  const [draftInputs, setDraftInputs] = useState(null);
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState("");
  const draftRequestRef = useRef(false);
  const draftRequestKeyRef = useRef(null);
  const [validationReport, setValidationReport] = useState(null);
  const [validationHistory, setValidationHistory] = useState([]);
  const [validationDecision, setValidationDecision] = useState(null);
  const [validationLoading, setValidationLoading] = useState(false);
  const [validationError, setValidationError] = useState("");
  const validationRequestRef = useRef(false);
  const validationRequestKeyRef = useRef(null);

  const researchUiEnabled = import.meta.env?.VITE_STAGED_RESEARCH_UI_ENABLED === "true";
  useEffect(() => {
    if (!auth.user) return;
    const savedId = window.localStorage.getItem("articleflow.researchWorkflowId");
    if (!savedId) return;
    let active = true;
    Promise.all([
      articleApi.getResearchWorkflow(savedId),
      articleApi.getStage1Research(savedId),
    ]).then(([run, saved]) => {
      if (!active) return;
      setResearchWorkflow(run.workflow);
      setResearchDraft(saved.research ?? null);
      setResearchApproved(["EVIDENCE", "OUTLINE", "DRAFT", "VALIDATION", "REVISION", "FINALIZATION"].includes(run.workflow?.currentStage));
    }).catch(() => {
      window.localStorage.removeItem("articleflow.researchWorkflowId");
    });
    return () => { active = false; };
  }, [auth.user]);

  useEffect(() => {
    if (researchWorkflow?.id) {
      window.localStorage.setItem("articleflow.researchWorkflowId", researchWorkflow.id);
    }
  }, [researchWorkflow]);

  useEffect(() => {
    if (researchWorkflow?.currentStage) setWorkflowViewStage(stageForWorkflow(researchWorkflow.currentStage));
  }, [researchWorkflow?.currentStage]);

  useEffect(() => {
    if (!auth.user || !researchWorkflow?.id || !["EVIDENCE", "OUTLINE", "DRAFT", "VALIDATION", "REVISION"].includes(researchWorkflow.currentStage)) return;
    let active = true;
    setEvidenceLoading(true);
    articleApi.getStage2Evidence(researchWorkflow.id).then((result) => {
      if (!active) return;
      setEvidenceArtifact(result.evidence ?? null);
      setEvidenceHistory(result.history ?? []);
      setEvidenceSources(result.evidence?.sources ?? []);
      setEvidenceClaims(result.evidence?.claims ?? result.proposedClaims ?? []);
    }).catch((error) => {
      if (active) setEvidenceError(getApiErrorMessage(error));
    }).finally(() => {
      if (active) setEvidenceLoading(false);
    });
    return () => { active = false; };
  }, [auth.user, researchWorkflow?.id, researchWorkflow?.currentStage]);

  useEffect(() => {
    if (!auth.user || !researchWorkflow?.id || !["VALIDATION", "REVISION"].includes(researchWorkflow.currentStage)) return;
    let active = true;
    setValidationLoading(true);
    articleApi.getStage5Validation(researchWorkflow.id).then((result) => {
      if (!active) return;
      setValidationReport(result.report ?? null);
      setValidationHistory(result.history ?? []);
      setValidationDecision(result.decision ?? null);
    }).catch((error) => { if (active) setValidationError(getApiErrorMessage(error)); })
      .finally(() => { if (active) setValidationLoading(false); });
    return () => { active = false; };
  }, [auth.user, researchWorkflow?.id, researchWorkflow?.currentStage]);

  useEffect(() => {
    if (!auth.user || !researchWorkflow?.id || !["DRAFT", "VALIDATION", "REVISION"].includes(researchWorkflow.currentStage)) return;
    let active = true;
    setDraftLoading(true);
    articleApi.getStage4Draft(researchWorkflow.id).then((result) => {
      if (!active) return;
      setDraftArtifact(result.draft ?? null);
      setDraftHistory(result.history ?? []);
      setDraftApproval(result.approval ?? null);
      setDraftMarkdown(result.draft?.markdown ?? "");
      setDraftInputs(result.inputs ?? null);
    }).catch((error) => { if (active) setDraftError(getApiErrorMessage(error)); })
      .finally(() => { if (active) setDraftLoading(false); });
    return () => { active = false; };
  }, [auth.user, researchWorkflow?.id, researchWorkflow?.currentStage]);

  useEffect(() => {
    if (!auth.user || !researchWorkflow?.id || !["OUTLINE", "DRAFT", "VALIDATION", "REVISION"].includes(researchWorkflow.currentStage)) return;
    let active = true;
    setOutlineLoading(true);
    articleApi.getStage3Outline(researchWorkflow.id).then((result) => {
      if (!active) return;
      setOutlineArtifact(result.outline ?? null);
      setOutlineJson(result.outline ? JSON.stringify(result.outline.outline, null, 2) : "");
      setOutlineHistory(result.history ?? []);
      setOutlineApproval(result.approval ?? null);
      setOutlineSupportingEvidence(result.supportingEvidence ?? []);
    }).catch((error) => { if (active) setOutlineError(getApiErrorMessage(error)); })
      .finally(() => { if (active) setOutlineLoading(false); });
    return () => { active = false; };
  }, [auth.user, researchWorkflow?.id, researchWorkflow?.currentStage]);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState("");
  const [messages, setMessages] = useState([]);
  const [conversationId, setConversationId] = useState(null);
  const [activeArticleId, setActiveArticleId] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [articles, setArticles] = useState([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [downloadingArticleId, setDownloadingArticleId] = useState(null);
  const oneShotTestAvailable =
    auth.user &&
    !generationStatus.generationEnabled &&
    generationStatus.oneShotGenerationTest?.available === true;
  const oneShotTestKeyword =
    generationStatus.oneShotGenerationTest?.keyword ?? "";
  const canSubmitKeyword =
    generationStatus.generationEnabled ||
    (oneShotTestAvailable &&
      keyword.trim() === oneShotTestKeyword);

  const checkHealth = useCallback(async () => {
    setHealth({ state: "checking", message: "Connecting to ArticleFlow" });
    try {
      const result = await articleApi.health();
      setHealth({
        state: "connected",
        message: result.status === "ok" ? "Service online" : "Service unavailable",
      });
    } catch (error) {
      setHealth({ state: "error", message: getApiErrorMessage(error) });
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    const [conversationResult, articleResult] = await Promise.all([
      articleApi.listConversations(),
      articleApi.listArticles(),
    ]);
    setConversations(conversationResult.conversations ?? []);
    setArticles(articleResult.articles ?? []);
  }, []);

  useEffect(() => {
    let mounted = true;
    async function initialize() {
      checkHealth();
      try {
        const [status, configuration, session] = await Promise.all([
          articleApi.status(),
          articleApi.authConfiguration(),
          articleApi.session(),
        ]);
        if (!mounted) return;
        setGenerationStatus(status);
        setAuth({
          loading: false,
          user: session.user ?? null,
          csrfToken: session.csrfToken ?? null,
          registrationEnabled: configuration.registrationEnabled === true,
        });
        if (session.user) {
          try {
            const [conversationResult, articleResult] = await Promise.all([
              articleApi.listConversations(),
              articleApi.listArticles(),
            ]);
            if (!mounted) return;
            setConversations(conversationResult.conversations ?? []);
            setArticles(articleResult.articles ?? []);
          } catch (error) {
            if (mounted) setPageError(getApiErrorMessage(error));
          }
        }
      } catch (error) {
        if (mounted) {
          setAuth((current) => ({ ...current, loading: false }));
          setPageError(getApiErrorMessage(error));
        }
      }
    }
    initialize();
    return () => {
      mounted = false;
    };
  }, [checkHealth]);

  const submitAuthentication = async (event) => {
    event.preventDefault();
    setAuthError("");
    setAuthSubmitting(true);
    try {
      const authenticate = authMode === "register" ? articleApi.register : articleApi.login;
      const result = await authenticate(authForm);
      const status = await articleApi.status();
      setGenerationStatus(status);
      setAuth({
        loading: false,
        user: result.user,
        csrfToken: result.csrfToken,
        registrationEnabled: auth.registrationEnabled,
      });
      setAuthForm({ email: "", password: "" });
      await refreshHistory();
    } catch (error) {
      setAuthError(getApiErrorMessage(error));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const signOut = async () => {
    setPageError("");
    try {
      await articleApi.logout(auth.csrfToken);
      setAuth((current) => ({ ...current, user: null, csrfToken: null }));
      setConversations([]);
      setArticles([]);
      beginConversation();
    } catch (error) {
      setPageError(getApiErrorMessage(error));
    }
  };

  const beginConversation = () => {
    setConversationId(null);
    setActiveArticleId(null);
    setMessages([]);
    setPageError("");
    setKeyword("");
    setSidebarOpen(false);
  };

  const loadArticle = useCallback(async (articleId) => {
    setPageError("");
    setHistoryLoading(true);
    try {
      const [article, statusResult, validationResult] = await Promise.all([
        articleApi.getArticle(articleId),
        articleApi.getGenerationStatus(articleId),
        articleApi.getValidationReport(articleId),
      ]);
      setActiveArticleId(articleId);
      setArticles((current) => {
        const remaining = current.filter((item) => item.id !== articleId);
        return [{
          id: articleId,
          keyword: article.keyword,
          status: statusResult.status ?? article.status,
          createdAt: article.createdAt,
        }, ...remaining];
      });
      setMessages([
        { role: "user", content: article.keyword, id: `keyword-${articleId}` },
        {
          role: "assistant",
          content: article.generatedResponse ?? "",
          articleId,
          status: statusResult.status ?? article.status,
          validationReport: validationResult.report ?? null,
          id: `article-${articleId}`,
        },
      ]);
    } catch (error) {
      setPageError(getApiErrorMessage(error));
    } finally {
      setHistoryLoading(false);
      setSidebarOpen(false);
    }
  }, []);

  const loadConversation = useCallback(async (entry) => {
    setPageError("");
    setHistoryLoading(true);
    try {
      const conversation = await articleApi.getConversation(entry.id);
      const articleIds = [...new Set(
        (conversation.messages ?? [])
          .map((message) => message.linkedArticle?.id)
          .filter(Boolean),
      )];
      const articleResults = await Promise.all(articleIds.map(async (id) => {
        const [article, statusResult, validationResult] = await Promise.all([
          articleApi.getArticle(id),
          articleApi.getGenerationStatus(id),
          articleApi.getValidationReport(id),
        ]);
        return { id, article, status: statusResult.status, validation: validationResult.report };
      }));
      const articleById = new Map(articleResults.map((result) => [result.id, result]));
      setConversationId(conversation.id);
      setMessages((conversation.messages ?? []).map((message) => {
        const linkedArticle = message.linkedArticle?.id
          ? articleById.get(message.linkedArticle.id)
          : null;
        return {
          id: message.id,
          role: message.role,
          content: linkedArticle?.article.generatedResponse || message.content,
          articleId: linkedArticle?.id ?? null,
          status: linkedArticle?.status,
          validationReport: linkedArticle?.validation ?? null,
        };
      }));
      setArticles((current) => {
        const loaded = articleResults.map(({ id, article, status }) => ({
          id,
          keyword: article.keyword,
          status,
          createdAt: article.createdAt,
        }));
        return [...loaded, ...current.filter((item) => !loaded.some(({ id }) => id === item.id))];
      });
      setActiveArticleId(null);
    } catch (error) {
      setPageError(getApiErrorMessage(error));
    } finally {
      setHistoryLoading(false);
      setSidebarOpen(false);
    }
  }, []);

  // Generate Stage 1 research
  const generateResearchPreview = async () => {
    const topic = keyword.trim();

    if (!researchSourceText.trim()) {
      setResearchError("Source material is required by the current research workflow. Expand “Add source material” below and paste your notes or document text.");
      return;
    }

    if (
      !researchUiEnabled ||
      !topic ||
      researchSourceText.length > 80000 ||
      !auth.user ||
      !auth.csrfToken ||
      researchRequestRef.current ||
      researchApproved ||
      researchDraft
    ) return;

    researchRequestRef.current = true;
    setResearchLoading(true);
    setResearchError("");

    try {
      let workflow = researchWorkflow;

      if (!workflow) {
        const key = `research-${crypto.randomUUID()}`;

        const created = await articleApi.createResearchWorkflow(
          topic,
          key,
          auth.csrfToken,
        );

        workflow = created.workflow;
        setResearchWorkflow(workflow);
      }

      const result = await articleApi.generateStage1Research(
        workflow.id,
        researchSourceText,
        auth.csrfToken,
      );

      if (result.research) {
        setResearchDraft(result.research);
      }

      if (result.workflow) {
        setResearchWorkflow(result.workflow);
      }
    } catch (error) {
      setResearchError(getApiErrorMessage(error));
    } finally {
      researchRequestRef.current = false;
      setResearchLoading(false);
    }
  };

  // Reload research already saved in MySQL
  const refreshResearchPreview = async () => {
    if (
      !researchUiEnabled ||
      !researchWorkflow?.id ||
      researchRequestRef.current
    ) return;

    researchRequestRef.current = true;
    setResearchLoading(true);
    setResearchError("");

    try {
      const [run, result] = await Promise.all([
        articleApi.getResearchWorkflow(researchWorkflow.id),
        articleApi.getStage1Research(researchWorkflow.id),
      ]);

      setResearchWorkflow(run.workflow);
      setResearchDraft(result.research ?? null);

      setResearchApproved(["EVIDENCE", "OUTLINE", "DRAFT", "VALIDATION", "REVISION", "FINALIZATION"].includes(run.workflow?.currentStage));
    } catch (error) {
      setResearchError(getApiErrorMessage(error));
    } finally {
      researchRequestRef.current = false;
      setResearchLoading(false);
    }
  };

  // Approve the saved Stage 1 research
  const approveResearchPreview = async () => {
    if (
      !researchUiEnabled ||
      !researchWorkflow?.id ||
      researchWorkflow.currentStage !== "RESEARCH_APPROVAL" ||
      !researchDraft?.version ||
      !researchDraft?.contentSha256 ||
      !auth.csrfToken ||
      researchRequestRef.current ||
      researchApproved
    ) return;

    researchRequestRef.current = true;
    setResearchLoading(true);
    setResearchError("");

    try {
      const result = await articleApi.approveStage1Research(
        researchWorkflow.id,
        researchDraft.version,
        researchDraft.contentSha256,
        auth.csrfToken,
      );

      setResearchWorkflow(result.workflow);
      setResearchApproved(true);
    } catch (error) {
      setResearchError(getApiErrorMessage(error));
    } finally {
      researchRequestRef.current = false;
      setResearchLoading(false);
    }
  };

  const requestResearchRevision = async () => {
    if (
      !researchWorkflow?.id || !researchRevisionInstruction.trim() ||
      !auth.csrfToken || researchRequestRef.current
    ) return;
    researchRequestRef.current = true;
    setResearchLoading(true);
    setResearchError("");
    try {
      const result = await articleApi.reviseStage1Research(
        researchWorkflow.id, researchRevisionInstruction.trim(), auth.csrfToken,
      );
      setResearchWorkflow(result.workflow);
      setResearchDraft(result.research);
      setResearchRevisionInstruction("");
      setResearchApproved(false);
    } catch (error) {
      setResearchError(getApiErrorMessage(error));
    } finally {
      researchRequestRef.current = false;
      setResearchLoading(false);
    }
  };

  const addEvidenceSource = () => {
    evidenceSaveKeyRef.current = null;
    setEvidenceSources((current) => [...current, {
      key: `source-${crypto.randomUUID()}`,
      sourceUrl: "",
      title: "",
      content: "",
      retrievalStatus: "MANUAL",
    }]);
  };

  const updateEvidenceSource = (key, field, value) => {
    evidenceSaveKeyRef.current = null;
    setEvidenceSources((current) => current.map((source) =>
      source.key === key ? { ...source, [field]: value } : source,
    ));
  };

  const updateEvidenceClaim = (claimId, update) => {
    evidenceSaveKeyRef.current = null;
    setEvidenceClaims((current) => current.map((claim) =>
      claim.id === claimId ? { ...claim, ...update } : claim,
    ));
  };

  const saveEvidenceRevision = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "EVIDENCE" ||
      !auth.csrfToken || evidenceRequestRef.current || !evidenceSources.length || !evidenceClaims.length) return;
    evidenceRequestRef.current = true;
    setEvidenceLoading(true);
    setEvidenceError("");
    try {
      evidenceSaveKeyRef.current ??= crypto.randomUUID();
      const result = await articleApi.saveStage2Evidence(researchWorkflow.id, {
        expectedVersion: evidenceArtifact?.version ?? 0,
        expectedHash: evidenceArtifact?.contentSha256 ?? null,
        sources: evidenceSources.map(({ key, sourceUrl, title, content }) => ({ key, sourceUrl, title, content })),
        claims: evidenceClaims.map(({ id, text, status, sourceRefs, reviewNote }) => ({ id, text, status, sourceRefs, reviewNote })),
      }, auth.csrfToken, evidenceSaveKeyRef.current);
      evidenceSaveKeyRef.current = null;
      setEvidenceArtifact(result.evidence);
      setEvidenceHistory((current) => [{
        version: result.evidence.version,
        contentSha256: result.evidence.contentSha256,
        createdAt: result.evidence.createdAt,
        claimCount: result.evidence.claims.length,
        sourceCount: result.evidence.sources.length,
      }, ...current.filter((entry) => entry.version !== result.evidence.version)]);
      setEvidenceSources(result.evidence.sources);
      setEvidenceClaims(result.evidence.claims);
      if (result.workflow) setResearchWorkflow(result.workflow);
    } catch (error) {
      setEvidenceError(getApiErrorMessage(error));
    } finally {
      evidenceRequestRef.current = false;
      setEvidenceLoading(false);
    }
  };

  const approveEvidence = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "EVIDENCE" ||
      !evidenceArtifact?.version || !evidenceArtifact?.contentSha256 || !auth.csrfToken ||
      evidenceRequestRef.current || evidenceClaims.some((claim) => claim.status === "UNREVIEWED")) return;
    evidenceRequestRef.current = true;
    setEvidenceLoading(true);
    setEvidenceError("");
    try {
      const result = await articleApi.approveStage2Evidence(
        researchWorkflow.id, evidenceArtifact.version, evidenceArtifact.contentSha256, auth.csrfToken,
      );
      setResearchWorkflow(result.workflow);
      setResearchApproved(true);
    } catch (error) {
      setEvidenceError(getApiErrorMessage(error));
    } finally {
      evidenceRequestRef.current = false;
      setEvidenceLoading(false);
    }
  };

  const refreshEvidence = async () => {
    if (!researchWorkflow?.id || evidenceRequestRef.current) return;
    evidenceRequestRef.current = true;
    setEvidenceLoading(true);
    setEvidenceError("");
    try {
      const result = await articleApi.getStage2Evidence(researchWorkflow.id);
      setEvidenceArtifact(result.evidence ?? null);
      setEvidenceHistory(result.history ?? []);
      setEvidenceSources(result.evidence?.sources ?? []);
      setEvidenceClaims(result.evidence?.claims ?? result.proposedClaims ?? []);
    } catch (error) {
      setEvidenceError(getApiErrorMessage(error));
    } finally {
      evidenceRequestRef.current = false;
      setEvidenceLoading(false);
    }
  };

  const refreshOutline = async () => {
    if (!researchWorkflow?.id || outlineRequestRef.current) return;
    outlineRequestRef.current = true; setOutlineLoading(true); setOutlineError("");
    try {
      const result = await articleApi.getStage3Outline(researchWorkflow.id);
      setOutlineArtifact(result.outline ?? null); setOutlineJson(result.outline ? JSON.stringify(result.outline.outline, null, 2) : "");
      setOutlineHistory(result.history ?? []); setOutlineApproval(result.approval ?? null);
      setOutlineSupportingEvidence(result.supportingEvidence ?? []);
    } catch (error) { setOutlineError(getApiErrorMessage(error)); }
    finally { outlineRequestRef.current = false; setOutlineLoading(false); }
  };

  const generateOutline = async (revision = false) => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "OUTLINE" || !auth.csrfToken || outlineRequestRef.current) return;
    outlineRequestRef.current = true; setOutlineLoading(true); setOutlineError("");
    try {
      outlineRequestKeyRef.current ??= crypto.randomUUID();
      const result = await articleApi.generateStage3Outline(researchWorkflow.id, {
        expectedVersion: outlineArtifact?.version ?? 0,
        expectedHash: outlineArtifact?.contentSha256 ?? null,
        revisionInstruction: revision ? outlineRevisionInstruction.trim() : "",
      }, auth.csrfToken, outlineRequestKeyRef.current);
      outlineRequestKeyRef.current = null;
      setOutlineArtifact(result.outline); setOutlineJson(JSON.stringify(result.outline.outline, null, 2));
      if (result.workflow) setResearchWorkflow(result.workflow);
      setOutlineHistory((history) => [result.outline, ...history.filter((item) => item.version !== result.outline.version)]);
    } catch (error) { outlineRequestKeyRef.current = null; setOutlineError(getApiErrorMessage(error)); }
    finally { outlineRequestRef.current = false; setOutlineLoading(false); }
  };

  const saveOutlineEdits = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "OUTLINE" || !auth.csrfToken || outlineRequestRef.current) return;
    outlineRequestRef.current = true; setOutlineLoading(true); setOutlineError("");
    try {
      const edited = JSON.parse(outlineJson);
      outlineRequestKeyRef.current ??= crypto.randomUUID();
      const result = await articleApi.saveStage3Outline(researchWorkflow.id, {
        expectedVersion: outlineArtifact?.version ?? 0,
        expectedHash: outlineArtifact?.contentSha256 ?? null,
        outline: edited,
      }, auth.csrfToken, outlineRequestKeyRef.current);
      outlineRequestKeyRef.current = null;
      setOutlineArtifact(result.outline); setOutlineJson(JSON.stringify(result.outline.outline, null, 2));
      if (result.workflow) setResearchWorkflow(result.workflow);
      setOutlineHistory((history) => [result.outline, ...history.filter((item) => item.version !== result.outline.version)]);
    } catch (error) { outlineRequestKeyRef.current = null; setOutlineError(error instanceof SyntaxError ? "Outline editor contains invalid JSON." : getApiErrorMessage(error)); }
    finally { outlineRequestRef.current = false; setOutlineLoading(false); }
  };

  const approveOutline = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "OUTLINE" || !outlineArtifact?.version || !auth.csrfToken || outlineRequestRef.current) return;
    outlineRequestRef.current = true; setOutlineLoading(true); setOutlineError("");
    try {
      const result = await articleApi.approveStage3Outline(researchWorkflow.id, outlineArtifact.version, outlineArtifact.contentSha256, auth.csrfToken);
      setResearchWorkflow(result.workflow); setOutlineApproval({ outlineVersion: outlineArtifact.version, outlineHash: outlineArtifact.contentSha256, approvedAt: new Date().toISOString() });
    } catch (error) { setOutlineError(getApiErrorMessage(error)); }
    finally { outlineRequestRef.current = false; setOutlineLoading(false); }
  };

  const recoverOutline = async () => {
    if (!researchWorkflow?.id || !auth.csrfToken || outlineRequestRef.current || !window.confirm("Confirm the earlier outline request has stopped before recovery.")) return;
    outlineRequestRef.current = true; setOutlineLoading(true); setOutlineError("");
    try {
      await articleApi.recoverStage3Outline(researchWorkflow.id, true, auth.csrfToken);
      const result = await articleApi.getStage3Outline(researchWorkflow.id);
      setOutlineArtifact(result.outline ?? null); setOutlineJson(result.outline ? JSON.stringify(result.outline.outline, null, 2) : "");
      setOutlineHistory(result.history ?? []); setOutlineApproval(result.approval ?? null);
      setOutlineSupportingEvidence(result.supportingEvidence ?? []);
      const current = await articleApi.getResearchWorkflow(researchWorkflow.id); setResearchWorkflow(current.workflow);
    }
    catch (error) { setOutlineError(getApiErrorMessage(error)); }
    finally { outlineRequestRef.current = false; setOutlineLoading(false); }
  };

  const refreshDraft = async () => {
    if (!researchWorkflow?.id || draftRequestRef.current) return;
    draftRequestRef.current = true; setDraftLoading(true); setDraftError("");
    try {
      const result = await articleApi.getStage4Draft(researchWorkflow.id);
      setDraftArtifact(result.draft ?? null); setDraftHistory(result.history ?? []);
      setDraftApproval(result.approval ?? null); setDraftMarkdown(result.draft?.markdown ?? ""); setDraftInputs(result.inputs ?? null);
    } catch (error) { setDraftError(getApiErrorMessage(error)); }
    finally { draftRequestRef.current = false; setDraftLoading(false); }
  };

  const generateDraft = async (revision = false) => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "DRAFT" || !auth.csrfToken || draftRequestRef.current) return;
    draftRequestRef.current = true; setDraftLoading(true); setDraftError("");
    try {
      draftRequestKeyRef.current ??= crypto.randomUUID();
      const result = await articleApi.generateStage4Draft(researchWorkflow.id, {
        expectedVersion: draftArtifact?.version ?? 0, expectedHash: draftArtifact?.contentSha256 ?? null,
        revisionInstruction: revision ? draftRevisionInstruction.trim() : "",
      }, auth.csrfToken, draftRequestKeyRef.current);
      draftRequestKeyRef.current = null;
      setDraftArtifact(result.draft); setDraftMarkdown(result.draft.markdown);
      setDraftHistory((history) => [result.draft, ...history.filter((item) => item.version !== result.draft.version)]);
      if (result.workflow) setResearchWorkflow(result.workflow);
    } catch (error) { setDraftError(getApiErrorMessage(error)); }
    finally { draftRequestRef.current = false; setDraftLoading(false); }
  };

  const saveDraft = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "DRAFT" || !draftArtifact || !auth.csrfToken || draftRequestRef.current) return;
    draftRequestRef.current = true; setDraftLoading(true); setDraftError("");
    try {
      draftRequestKeyRef.current ??= crypto.randomUUID();
      const result = await articleApi.saveStage4Draft(researchWorkflow.id, { expectedVersion: draftArtifact.version, expectedHash: draftArtifact.contentSha256, markdown: draftMarkdown }, auth.csrfToken, draftRequestKeyRef.current);
      draftRequestKeyRef.current = null; setDraftArtifact(result.draft); setDraftMarkdown(result.draft.markdown);
      setDraftHistory((history) => [result.draft, ...history.filter((item) => item.version !== result.draft.version)]);
    } catch (error) { setDraftError(getApiErrorMessage(error)); }
    finally { draftRequestRef.current = false; setDraftLoading(false); }
  };

  const approveDraft = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "DRAFT" || !draftArtifact || !auth.csrfToken || draftRequestRef.current) return;
    draftRequestRef.current = true; setDraftLoading(true); setDraftError("");
    try {
      const result = await articleApi.approveStage4Draft(researchWorkflow.id, draftArtifact.version, draftArtifact.contentSha256, auth.csrfToken);
      setResearchWorkflow(result.workflow); setDraftApproval({ draftVersion: draftArtifact.version, draftHash: draftArtifact.contentSha256, approvedAt: new Date().toISOString() });
    } catch (error) { setDraftError(getApiErrorMessage(error)); }
    finally { draftRequestRef.current = false; setDraftLoading(false); }
  };

  const recoverDraft = async () => {
    if (!researchWorkflow?.id || !auth.csrfToken || draftRequestRef.current || !window.confirm("Confirm the earlier article draft request has stopped before recovery.")) return;
    draftRequestRef.current = true; setDraftLoading(true); setDraftError("");
    try {
      const result = await articleApi.recoverStage4Draft(researchWorkflow.id, true, auth.csrfToken);
      setDraftArtifact(result.draft ?? null); setDraftHistory(result.history ?? []); setDraftApproval(result.approval ?? null); setDraftMarkdown(result.draft?.markdown ?? ""); setDraftInputs(result.inputs ?? null);
      const current = await articleApi.getResearchWorkflow(researchWorkflow.id); setResearchWorkflow(current.workflow);
    } catch (error) { setDraftError(getApiErrorMessage(error)); }
    finally { draftRequestRef.current = false; setDraftLoading(false); }
  };

  const refreshValidation = async () => {
    if (!researchWorkflow?.id || validationRequestRef.current) return;
    validationRequestRef.current = true; setValidationLoading(true); setValidationError("");
    try {
      const result = await articleApi.getStage5Validation(researchWorkflow.id);
      setValidationReport(result.report ?? null); setValidationHistory(result.history ?? []); setValidationDecision(result.decision ?? null);
    } catch (error) { setValidationError(getApiErrorMessage(error)); }
    finally { validationRequestRef.current = false; setValidationLoading(false); }
  };

  const runValidation = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "VALIDATION" || !auth.csrfToken || validationRequestRef.current) return;
    validationRequestRef.current = true; setValidationLoading(true); setValidationError("");
    try {
      validationRequestKeyRef.current ??= crypto.randomUUID();
      const result = await articleApi.runStage5Validation(researchWorkflow.id, auth.csrfToken, validationRequestKeyRef.current);
      validationRequestKeyRef.current = null;
      setValidationReport(result.report); setValidationHistory((history) => [result.report, ...history.filter((entry) => entry.version !== result.report.version)]);
      const saved = await articleApi.getResearchWorkflow(researchWorkflow.id); setResearchWorkflow(saved.workflow);
    } catch (error) { setValidationError(getApiErrorMessage(error)); }
    finally { validationRequestRef.current = false; setValidationLoading(false); }
  };

  const recoverValidation = async () => {
    if (!researchWorkflow?.id || !auth.csrfToken || validationRequestRef.current || !window.confirm("Confirm the earlier validation operation has stopped before recovery.")) return;
    validationRequestRef.current = true; setValidationLoading(true); setValidationError("");
    try {
      const result = await articleApi.recoverStage5Validation(researchWorkflow.id, true, auth.csrfToken);
      setValidationReport(result.report ?? null); setValidationHistory(result.history ?? []); setValidationDecision(result.decision ?? null);
      const saved = await articleApi.getResearchWorkflow(researchWorkflow.id); setResearchWorkflow(saved.workflow);
    } catch (error) { setValidationError(getApiErrorMessage(error)); }
    finally { validationRequestRef.current = false; setValidationLoading(false); }
  };

  const decideValidation = async () => {
    if (!researchWorkflow?.id || researchWorkflow.currentStage !== "VALIDATION" || !validationReport || !auth.csrfToken || validationRequestRef.current) return;
    validationRequestRef.current = true; setValidationLoading(true); setValidationError("");
    try {
      const result = await articleApi.decideStage5Validation(researchWorkflow.id, validationReport.version, validationReport.reportHash, auth.csrfToken);
      setResearchWorkflow(result.workflow); setValidationDecision({ reportVersion: validationReport.version, reportHash: validationReport.reportHash, decision: "CONTINUE_TO_REVISION", createdAt: new Date().toISOString() });
    } catch (error) { setValidationError(getApiErrorMessage(error)); }
    finally { validationRequestRef.current = false; setValidationLoading(false); }
  };

  const stageProgress = researchWorkflow ? ({
    RESEARCH: 1,
    RESEARCH_APPROVAL: 1,
    EVIDENCE: 2,
    OUTLINE: 3,
    DRAFT: 4,
    VALIDATION: 5,
    REVISION: 6,
    FINALIZATION: 7,
  }[researchWorkflow.currentStage] ?? 1) : 1;

  const recoverResearch = async () => {
    if (!researchWorkflow?.id || !auth.csrfToken || researchRequestRef.current) return;
    if (!window.confirm("Confirm the earlier research request has stopped before recovery.")) return;
    researchRequestRef.current = true;
    setResearchLoading(true);
    setResearchError("");
    try {
      const result = await articleApi.recoverStage1Research(researchWorkflow.id, true, auth.csrfToken);
      setResearchWorkflow(result.workflow);
      const saved = await articleApi.getStage1Research(researchWorkflow.id);
      setResearchDraft(saved.research ?? null);
    } catch (error) {
      setResearchError(getApiErrorMessage(error));
    } finally {
      researchRequestRef.current = false;
      setResearchLoading(false);
    }
  };

  const submitKeyword = async (event) => {
    event.preventDefault();
    if (creationMode === "staged") {
      await generateResearchPreview();
      return;
    }
    const submittedKeyword = keyword.trim();
    const isOneShotTestRequest =
      oneShotTestAvailable && submittedKeyword === oneShotTestKeyword;
    if (
      !submittedKeyword ||
      loading ||
      !auth.user ||
      !canSubmitKeyword
    ) return;

    setPageError("");
    setLoading(true);
    setMessages((current) => [
      ...current,
      { id: `pending-${Date.now()}`, role: "user", content: submittedKeyword },
    ]);
    setKeyword("");

    try {
      const result = await articleApi.generate({
        keyword: submittedKeyword,
        ...(conversationId ? { conversationId } : {}),
      }, auth.csrfToken);
      if (result.conversationId) {
        setConversationId(result.conversationId);
        setConversations((current) => {
          const exists = current.some(({ id }) => id === result.conversationId);
          return exists
            ? current
            : [{
                id: result.conversationId,
                title: submittedKeyword,
                updatedAt: new Date().toISOString(),
              }, ...current];
        });
      }
      if (result.articleId) {
        setActiveArticleId(result.articleId);
        setArticles((current) => [{
          id: result.articleId,
          keyword: submittedKeyword,
          status: result.status,
          createdAt: new Date().toISOString(),
        }, ...current.filter(({ id }) => id !== result.articleId)]);
      }
      if (result.markdown) {
        setMessages((current) => [
          ...current,
          {
            id: `article-${result.articleId ?? Date.now()}`,
            role: "assistant",
            content: result.markdown,
            articleId: result.articleId,
            status: result.status,
            validationReport: result.validationReport,
            requiresHumanReview: isOneShotTestRequest,
          },
        ]);
      }
      if (result.status !== "SUCCEEDED") {
        setPageError(result.error?.message ?? "The article was not marked as successfully generated.");
      }
    } catch (error) {
      const result = error?.payload;
      if (result?.articleId) {
        setActiveArticleId(result.articleId);
        setArticles((current) => [{
          id: result.articleId,
          keyword: submittedKeyword,
          status: result.status ?? "FAILED",
          createdAt: new Date().toISOString(),
        }, ...current.filter(({ id }) => id !== result.articleId)]);
        if (result.markdown) {
          setMessages((current) => [
            ...current,
            {
              id: `article-${result.articleId}`,
              role: "assistant",
              content: result.markdown,
              articleId: result.articleId,
              status: result.status ?? "FAILED",
              validationReport: result.validationReport,
              requiresHumanReview: isOneShotTestRequest,
            },
          ]);
        }
      }
      setPageError(getApiErrorMessage(error));
    } finally {
      setLoading(false);
      try {
        setGenerationStatus(await articleApi.status());
        await refreshHistory();
      } catch (refreshError) {
        setPageError((current) =>
          current || `The article result is shown, but history refresh failed: ${getApiErrorMessage(refreshError)}`,
        );
      }
    }
  };

  const downloadDocx = async (articleId) => {
    setPageError("");
    setDownloadingArticleId(articleId);
    try {
      const { blob, filename } = await articleApi.downloadDocx(articleId);
      const downloadUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    } catch (error) {
      setPageError(getApiErrorMessage(error));
    } finally {
      setDownloadingArticleId(null);
    }
  };

  const wordExportArticle = articles.find(
    ({ id, status }) =>
      generationStatus.docxExportEnabled &&
      id === activeArticleId &&
      status === "SUCCEEDED",
  );

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "sidebar--open" : ""}`} aria-label="Conversation navigation">
        <div className="sidebar__top">
          <a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="ArticleFlow home">
            <span className="brand__mark">A</span>
            <span className="brand__name">articleflow</span>
          </a>
          <button
            className="icon-button sidebar__close"
            type="button"
            aria-label="Close navigation"
            onClick={() => setSidebarOpen(false)}
          >
            ×
          </button>
        </div>

        <button className="new-chat-button" type="button" onClick={beginConversation}>
          <Icon name="plus" />
          <span>New conversation</span>
          <span className="new-chat-button__shortcut">⌘ K</span>
        </button>

        <div className="sidebar__section">
          <div className="sidebar__heading">
            <span><Icon name="clock" size={15} /> Conversations</span>
            <span className="sidebar__count">{conversations.length}</span>
          </div>
          {conversations.length ? (
            <nav className="history-list" aria-label="Recent conversations">
              {conversations.map((entry) => (
                <button
                  className={`history-item ${conversationId === entry.id ? "history-item--active" : ""}`}
                  key={entry.id}
                  type="button"
                  onClick={() => loadConversation(entry)}
                  disabled={historyLoading}
                  title={entry.title}
                >
                  <span className="history-item__title">{entry.title}</span>
                  <span className="history-item__date">{formatDate(entry.updatedAt)}</span>
                </button>
              ))}
            </nav>
          ) : (
            <p className="sidebar__empty">
              {auth.user ? "No saved conversations yet." : "Sign in to load your private history."}
            </p>
          )}
        </div>

        <div className="sidebar__section sidebar__section--articles">
          <div className="sidebar__heading">
            <span><Icon name="file" size={15} /> Article history</span>
            <span className="sidebar__count">{articles.length}</span>
          </div>
          {articles.length ? (
            <nav className="history-list" aria-label="Article history">
              {articles.map((article) => (
                <div className="history-item-row" key={article.id}>
                  <button
                    className={`history-item ${activeArticleId === article.id ? "history-item--active" : ""}`}
                    type="button"
                    onClick={() => loadArticle(article.id)}
                    disabled={historyLoading}
                    title={article.keyword}
                  >
                    <span className="history-item__title">{article.keyword}</span>
                    <span className="history-item__date">{article.status?.toLowerCase()}</span>
                  </button>
                  {generationStatus.docxExportEnabled && article.status === "SUCCEEDED" && (
                    <button
                      className="history-item__download"
                      type="button"
                      onClick={() => downloadDocx(article.id)}
                      disabled={downloadingArticleId === article.id}
                      aria-label={`Download Word document for ${article.keyword}`}
                    >
                      {downloadingArticleId === article.id ? "Preparing…" : "Word"}
                    </button>
                  )}
                </div>
              ))}
            </nav>
          ) : (
            <p className="sidebar__empty">
              {auth.user ? "No saved articles yet." : "Sign in to load your private history."}
            </p>
          )}
        </div>

        <div className="sidebar__footer">
          <div className={`connection-state connection-state--${health.state}`}>
            <span className="connection-state__dot" />
            <span>{health.message}</span>
          </div>
          <p>{generationStatus.generationMessage}</p>
        </div>
      </aside>

      {sidebarOpen && (
        <button
          className="sidebar-scrim"
          type="button"
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <main className="workspace">
        <header className="topbar">
          <button
            className="icon-button menu-toggle"
            type="button"
            aria-label="Open navigation"
            onClick={() => setSidebarOpen(true)}
          >
            <span />
            <span />
            <span />
          </button>
          <div className="topbar__context">
            <span className="topbar__eyebrow">Workspace</span>
          <span className="topbar__title">{researchUiEnabled && auth.user && creationMode === "staged" ? "Article creation" : conversationId ? "Conversation" : "New article"}</span>
          </div>
          <button className="topbar__new" type="button" onClick={beginConversation}>
            <Icon name="plus" size={16} />
            New chat
          </button>
          {auth.user && (
            <div className="account-control">
              <span className="account-control__email" title={auth.user.email}>{auth.user.email}</span>
              {auth.user.role === "ADMIN" && <span className="account-control__role">Admin</span>}
              <button className="account-control__button" type="button" onClick={signOut}>
                Sign out
              </button>
            </div>
          )}
        </header>

        <section className="chat-area" aria-label="Article conversation">
          <div className={`chat-scroll ${messages.length === 0 && !(researchUiEnabled && auth.user && creationMode === "staged") ? "chat-scroll--empty" : ""} ${researchUiEnabled && auth.user && creationMode === "staged" ? "chat-scroll--workflow" : ""}`}>
            {researchUiEnabled && auth.user && creationMode === "staged" && (
              <section className="workflow-dashboard" aria-label="Article creation dashboard">
                <div className="workflow-dashboard__heading">
                  <div>
                    <p className="workflow-dashboard__eyebrow">ArticleFlow Studio · Editorial workflow</p>
                    <h1>ArticleFlow</h1>
                    <p>{researchWorkflow
                      ? <><strong>{researchWorkflow.keyword}</strong> · Stage {stageProgress} of 7</>
                      : "Create an article, one reviewed step at a time."}</p>
                  </div>
                  <span className="workflow-dashboard__status"><i /> MySQL-backed workflow</span>
                </div>
                <div className="workflow-dashboard__toolbar">
                  <span>Workflow progress</span>
                  <div className="creation-mode-switch" role="group" aria-label="Article creation mode">
                    <button type="button" aria-pressed={creationMode === "staged"} onClick={() => setCreationMode("staged")}>Seven-stage workflow</button>
                    <button type="button" aria-pressed={creationMode === "legacy"} onClick={() => setCreationMode("legacy")}>Legacy / Quick Generate</button>
                  </div>
                </div>
                <WorkflowProgress workflow={researchWorkflow} selectedStage={workflowViewStage} onSelect={setWorkflowViewStage} />
                <p className="workflow-dashboard__hint">Saved work is restored from your account. Unimplemented stages remain unavailable.</p>
              </section>
            )}
            {messages.length === 0 ? (
              researchUiEnabled && auth.user && creationMode === "staged" ? null : <div className="welcome">
                <div className="welcome__badge" aria-hidden="true">
                  <span>A</span>
                  <i />
                </div>
                <p className="welcome__eyebrow">Your editorial workspace</p>
                <h1>What are we writing today?</h1>
                <p className="welcome__copy">
                  {auth.user
                    ? "Your conversations and articles are saved to your private workspace."
                    : "Sign in to access your private conversations and saved articles."}
                </p>
                <div className="availability-card" role="status">
                  <span className="availability-card__icon">i</span>
                  <span>
                    <strong>
                      {generationStatus.generationEnabled
                        ? "AI generation is enabled."
                        : oneShotTestAvailable
                          ? "LOCAL TEST MODE — one approved article attempt."
                          : "AI generation is disabled."}
                    </strong>
                    <span>{generationStatus.generationMessage}</span>
                  </span>
                </div>
                {!auth.user && !auth.loading && (
                  <form className="auth-form" onSubmit={submitAuthentication}>
                    <h2>{authMode === "register" ? "Create your account" : "Sign in to ArticleFlow"}</h2>
                    <label htmlFor="auth-email">Email</label>
                    <input
                      id="auth-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={authForm.email}
                      onChange={(event) => setAuthForm((current) => ({ ...current, email: event.target.value }))}
                    />
                    <label htmlFor="auth-password">Password</label>
                    <input
                      id="auth-password"
                      type="password"
                      autoComplete={authMode === "register" ? "new-password" : "current-password"}
                      minLength={authMode === "register" ? 12 : undefined}
                      required
                      value={authForm.password}
                      onChange={(event) => setAuthForm((current) => ({ ...current, password: event.target.value }))}
                    />
                    {authError && <p className="auth-form__error" role="alert">{authError}</p>}
                    <button className="auth-form__submit" type="submit" disabled={authSubmitting}>
                      {authSubmitting ? "Please wait…" : authMode === "register" ? "Create account" : "Sign in"}
                    </button>
                    {auth.registrationEnabled && (
                      <button
                        className="auth-form__switch"
                        type="button"
                        onClick={() => {
                          setAuthMode((current) => current === "login" ? "register" : "login");
                          setAuthError("");
                        }}
                      >
                        {authMode === "register" ? "Already have an account? Sign in" : "Create an account"}
                      </button>
                    )}
                  </form>
                )}
                {auth.loading && <p className="welcome__copy">Checking your secure sign-in…</p>}
              </div>
            ) : (
              <div className="message-list" aria-live="polite">
                {messages.map((message) => (
                  <Message key={message.id} message={message} onOpenArticle={loadArticle} />
                ))}
                {loading && (
                  <div className="loading-row" role="status" aria-live="polite">
                    <span className="loading-row__spinner" />
                    <span>Connecting securely to article generation…</span>
                  </div>
                )}
                {historyLoading && (
                  <div className="loading-row" role="status">
                    <span className="loading-row__spinner" />
                    <span>Loading saved conversation…</span>
                  </div>
                )}
                {wordExportArticle && (
                  <div className="export-row">
                    <button
                      className="export-button"
                      type="button"
                      onClick={() => downloadDocx(wordExportArticle.id)}
                      disabled={downloadingArticleId === wordExportArticle.id}
                      aria-label="Download Word document"
                    >
                      <Icon name="file" size={17} />
                      {downloadingArticleId === wordExportArticle.id ? "Preparing Word document…" : "Download Word"}
                    </button>
                    <span>Optional convenience copy; the saved Markdown remains canonical.</span>
                  </div>
                )}
              </div>
            )}
            <div className="chat-status" aria-live="polite">
              {pageError && (
                <div className="error-banner" role="alert">
                  <span className="error-banner__mark">!</span>
                  <span>{pageError}</span>
                  <button type="button" onClick={() => setPageError("")} aria-label="Dismiss error">×</button>
                </div>
              )}
            </div>
          {researchUiEnabled && auth.user && creationMode === "staged" && workflowViewStage === "RESEARCH" && researchWorkflow && (["RESEARCH", "RESEARCH_APPROVAL"].includes(researchWorkflow.currentStage) || Boolean(researchDraft)) && (
            <section aria-label="Stage 1 Research" className="workflow-stage workflow-research">
              <div className="workflow-conversation-meta"><span>Research · Version {researchDraft?.version ?? "in progress"}</span><button type="button" className="text-button" onClick={refreshResearchPreview} disabled={researchLoading}>Refresh saved status</button></div>
              {researchLoading && <p role="status" className="loading-row"><span className="loading-row__spinner" />Generating or restoring your research…</p>}
              {researchError && <p role="alert" className="error-banner">{researchError}</p>}

              {researchDraft && (
                <div style={{ marginTop: "16px" }}>
                  <h4>Research results · Version {researchDraft.version}</h4>

                  <MarkdownContent>
                    {researchDraft.content}
                  </MarkdownContent>

                  <p className="composer-note">
                    Preliminary research only. Independent evidence
                    verification is not complete.
                  </p>

                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <button
                      type="button"
                      onClick={approveResearchPreview}
                      disabled={
                        researchLoading ||
                        researchApproved ||
                        researchWorkflow?.currentStage !==
                          "RESEARCH_APPROVAL"
                      }
                    >
                      {researchApproved
                        ? "Research Approved"
                        : "Approve & Continue"}
                    </button>

                    <button
                      type="button"
                      onClick={requestResearchRevision}
                      disabled={
                        researchLoading ||
                        !researchRevisionInstruction.trim() ||
                        researchWorkflow?.currentStage !== "RESEARCH_APPROVAL"
                      }
                    >
                      {researchLoading ? "Revising…" : "Request Revision"}
                    </button>
                  </div>
                  <label htmlFor="research-revision-input">Revision instructions</label>
                  <textarea
                    id="research-revision-input"
                    value={researchRevisionInstruction}
                    onChange={(event) => setResearchRevisionInstruction(event.target.value)}
                    rows={3}
                    maxLength={4000}
                    disabled={researchLoading || researchWorkflow?.currentStage !== "RESEARCH_APPROVAL"}
                    placeholder="Describe what should be corrected or expanded."
                    style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0", padding: "10px" }}
                  />
                </div>
              )}

              {researchWorkflow?.stages?.some(({ stage, status }) =>
                (stage === "RESEARCH" || stage === "RESEARCH_APPROVAL") && status === "RUNNING"
              ) && (
                <button type="button" onClick={recoverResearch} disabled={researchLoading}>
                  Confirm stopped and recover research
                </button>
              )}

              {researchApproved && (
                <p role="status">
                  Research approved. Evidence Collection is the current workflow stage.
                </p>
              )}
            </section>
          )}

          {researchUiEnabled && auth.user && creationMode === "staged" && researchWorkflow && workflowViewStage === "EVIDENCE" && stageProgress >= 2 && (
            <section aria-label="Stage 2 Evidence Review" className="workflow-stage workflow-evidence">
              <h3>Stage 2 — Evidence Collection &amp; Verification</h3>
              <p role="status">Stage {stageProgress} of 7 · Workflow status: {researchWorkflow.status} · Current stage: {researchWorkflow.currentStage}</p>
              {/* Stage status is derived from the persisted workflow. */}

              <p className="composer-note">Approved research (version {evidenceArtifact?.inputResearchVersion ?? researchDraft?.version ?? "—"}) is the basis for these claims. Public HTTPS pages may be retrieved; unsupported page types or inaccessible URLs show an error. Pasting source text always works. No search API is used.</p>
              {evidenceError && <p role="alert" style={{ color: "crimson" }}>{evidenceError}</p>}
              {evidenceLoading && <p role="status">Loading or saving evidence…</p>}
              <button type="button" onClick={refreshEvidence} disabled={evidenceLoading}>Reload Saved Evidence</button>

              <h4>Sources</h4>
              {evidenceSources.map((source, index) => (
                <fieldset key={source.key} style={{ margin: "12px 0", padding: "12px" }}>
                  <legend>Source {index + 1} {source.retrievalStatus === "RETRIEVED" ? "· Retrieved" : source.retrievalStatus === "MANUAL_URL" ? "· User supplied text for URL" : "· Pasted source"}</legend>
                  <label>Source title
                    <input value={source.title ?? ""} maxLength={512} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceSource(source.key, "title", event.target.value)} />
                  </label>
                  <label style={{ display: "block", marginTop: "8px" }}>HTTPS source URL (optional)
                    <input type="url" value={source.sourceUrl ?? ""} placeholder="https://example.org/source" disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceSource(source.key, "sourceUrl", event.target.value)} />
                  </label>
                  <label style={{ display: "block", marginTop: "8px" }}>Pasted source document or excerpt
                    <textarea id={`evidence-source-text-${source.key}`} value={source.content ?? ""} maxLength={100000} rows={5} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceSource(source.key, "content", event.target.value)} placeholder="Paste the source text, or leave blank to retrieve a public HTTPS page." />
                  </label>
                  {researchWorkflow.currentStage === "EVIDENCE" && <button type="button" disabled={evidenceLoading} onClick={() => { evidenceSaveKeyRef.current = null; setEvidenceSources((current) => current.filter((item) => item.key !== source.key)); }}>Remove source</button>}
                </fieldset>
              ))}
              {researchWorkflow.currentStage === "EVIDENCE" && <button type="button" onClick={addEvidenceSource} disabled={evidenceLoading || evidenceSources.length >= 20}>Add source</button>}

              <h4>Research claims</h4>
              {researchWorkflow.currentStage === "EVIDENCE" && <button type="button" onClick={() => { evidenceSaveKeyRef.current = null; setEvidenceClaims((current) => [...current, { id: `manual-${crypto.randomUUID()}`, text: "", status: "UNREVIEWED", sourceRefs: [], reviewNote: "" }]); }} disabled={evidenceLoading || evidenceClaims.length >= 50}>Add claim</button>}
              <p>Every extracted claim starts as Unreviewed. To mark support as Verified, select a source and paste an exact excerpt from its saved text. Conflicting claims require excerpts from two sources. These labels record your review; ArticleFlow does not present automated similarity as factual verification.</p>
              {evidenceClaims.map((claim, index) => (
                <fieldset key={claim.id} style={{ margin: "12px 0", padding: "12px" }}>
                  <legend>Claim {index + 1} · {claim.status}</legend>
                  <label>Claim text
                    <textarea rows={2} maxLength={1200} value={claim.text} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceClaim(claim.id, { text: event.target.value })} />
                  </label>
                  <label style={{ display: "block", marginTop: "8px" }}>Review status
                    <select id={`evidence-claim-status-${claim.id}`} value={claim.status} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceClaim(claim.id, { status: event.target.value })}>
                      <option value="UNREVIEWED">Unreviewed</option>
                      <option value="VERIFIED">Verified by source review</option>
                      <option value="UNSUPPORTED">Unsupported by checked sources</option>
                      <option value="CONFLICTING">Conflicting sources</option>
                    </select>
                  </label>
                  <div style={{ marginTop: "8px" }}>Checked source excerpts</div>
                  {evidenceSources.map((source) => {
                    const ref = (claim.sourceRefs ?? []).find((item) => item.sourceKey === source.key);
                    return <div key={`${claim.id}-${source.key}`} style={{ margin: "8px 0", paddingLeft: "8px" }}>
                      <label>
                        <input type="checkbox" checked={Boolean(ref)} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => {
                          const refs = claim.sourceRefs ?? [];
                          updateEvidenceClaim(claim.id, { sourceRefs: event.target.checked
                            ? [...refs, { sourceKey: source.key, quote: "" }]
                            : refs.filter((item) => item.sourceKey !== source.key) });
                        }} /> {source.title || source.sourceUrl || source.key}
                      </label>
                      {ref && <label style={{ display: "block", marginLeft: "22px" }}>Exact supporting excerpt (must appear in saved source text)
                        <textarea id={`evidence-quote-${claim.id}-${source.key}`} rows={2} maxLength={2000} value={ref.quote} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceClaim(claim.id, { sourceRefs: (claim.sourceRefs ?? []).map((item) => item.sourceKey === source.key ? { ...item, quote: event.target.value } : item) })} />
                      </label>}
                    </div>;
                  })}
                  <label style={{ display: "block", marginTop: "8px" }}>Review note
                    <textarea id={`evidence-claim-note-${claim.id}`} rows={2} maxLength={2000} value={claim.reviewNote ?? ""} disabled={evidenceLoading || researchWorkflow.currentStage !== "EVIDENCE"} onChange={(event) => updateEvidenceClaim(claim.id, { reviewNote: event.target.value })} placeholder="Explain how the source supports, contradicts, or does not support this claim." />
                  </label>
                </fieldset>
              ))}

              {researchWorkflow.currentStage === "EVIDENCE" && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
                  <button type="button" onClick={saveEvidenceRevision} disabled={evidenceLoading || !evidenceSources.length || !evidenceClaims.length}>
                    {evidenceLoading ? "Saving…" : evidenceArtifact ? "Request Revision / Save New Version" : "Collect Evidence & Save Review"}
                  </button>
                  <button type="button" onClick={approveEvidence} disabled={evidenceLoading || !evidenceArtifact || !evidenceArtifact.contentSha256 || evidenceClaims.some((claim) => claim.status === "UNREVIEWED")}>
                    Approve Evidence &amp; Continue
                  </button>
                </div>
              )}
              {evidenceArtifact && <p>Saved evidence version {evidenceArtifact.version} · SHA-256 {evidenceArtifact.contentSha256}</p>}
              {evidenceHistory.length > 0 && <details>
                <summary>Evidence version history ({evidenceHistory.length})</summary>
                <ol>{evidenceHistory.map((entry) => <li key={entry.version}>
                  Version {entry.version} · {entry.sourceCount} sources · {entry.claimCount} claims · {new Date(entry.createdAt).toLocaleString()} · SHA-256 {entry.contentSha256}
                </li>)}</ol>
              </details>}
            </section>
          )}

          {researchUiEnabled && auth.user && creationMode === "staged" && researchWorkflow && workflowViewStage === "OUTLINE" && stageProgress >= 3 && (
            <section aria-label="Stage 3 SEO Outline Review" className="workflow-stage workflow-outline">
              <h3>Stage 3 — SEO Article Outline</h3>
              <p role="status">Stage {stageProgress} of 7 · Current stage: {researchWorkflow.currentStage} · Approved evidence version {evidenceArtifact?.version ?? "restored from MySQL"}</p>

              <p className="composer-note">Factual key points cite only evidence claims you marked Verified with checked source excerpts. Unsupported suggestions are labeled and must be independently reviewed.</p>
              {outlineSupportingEvidence.length > 0 && <details><summary>Approved evidence reviewed for this outline ({outlineSupportingEvidence.length} claims)</summary>
                {outlineSupportingEvidence.map((claim) => <div key={claim.id} style={{ padding: "8px", borderBottom: "1px solid #ddd" }}>
                  <strong>{claim.status} · {claim.id}</strong><p>{claim.text}</p>
                  {claim.sourceRefs?.map((ref, index) => <p key={index}><small>{ref.title || ref.sourceUrl || ref.sourceKey}: “{ref.quote}”</small></p>)}
                  {claim.reviewNote && <p><small>Reviewer note: {claim.reviewNote}</small></p>}
                </div>)}
              </details>}
              {outlineError && <p role="alert" style={{ color: "crimson" }}>{outlineError}</p>}
              {outlineLoading && <p role="status">Loading or processing outline…</p>}
              <button type="button" onClick={refreshOutline} disabled={outlineLoading}>Reload Saved Outline</button>
              {outlineArtifact && <>
                <h4>Outline version {outlineArtifact.version}</h4>
                <p>SHA-256 {outlineArtifact.contentSha256}</p>
                <h4>{outlineArtifact.outline.h1}</h4>
                <p><strong>Meta title:</strong> {outlineArtifact.outline.metaTitle}</p>
                <p><strong>Meta description:</strong> {outlineArtifact.outline.metaDescription}</p>
                <p><strong>Primary keyword:</strong> {outlineArtifact.outline.primaryKeyword} · <strong>Intent:</strong> {outlineArtifact.outline.searchIntent}</p>
                <p><strong>Audience:</strong> {outlineArtifact.outline.targetAudience}</p>
                <p><strong>Secondary keywords:</strong> {(outlineArtifact.outline.secondaryKeywords ?? []).join(", ")}</p>
                <p><strong>Semantic keywords:</strong> {(outlineArtifact.outline.semanticKeywords ?? []).join(", ")}</p>
                <h4>Introduction plan</h4><ul>{outlineArtifact.outline.introductionPlan?.map((item, index) => <li key={index}>{item}</li>)}</ul>
                {outlineArtifact.outline.sections?.map((section, index) => <section key={index}>
                  <h4>{section.h2}</h4><ul>{section.h3?.map((heading, subIndex) => <li key={subIndex}>{heading}</li>)}</ul>
                  {section.keyPoints?.map((point, pointIndex) => <p key={pointIndex}>✓ {point.text} <small>Supported by approved evidence: {point.evidenceClaimIds.join(", ")}</small></p>)}
                  {section.unverifiedSuggestions?.map((item, itemIndex) => <p key={itemIndex}>⚠ Unsupported suggestion: {item.text}</p>)}
                </section>)}
                {outlineArtifact.outline.faqs?.length > 0 && <><h4>FAQs</h4>{outlineArtifact.outline.faqs.map((faq, index) => <p key={index}><strong>{faq.question}</strong> — {faq.answerPlan} · {faq.supportStatus === "UNSUPPORTED" ? "Unsupported suggestion" : "Evidence referenced"}</p>)}</>}
                {outlineArtifact.outline.unverifiedSuggestions?.map((item, index) => <p key={index}>⚠ Unsupported suggestion: {item.text}</p>)}
                <p><strong>Conclusion:</strong> {outlineArtifact.outline.conclusion}</p><p><strong>CTA:</strong> {outlineArtifact.outline.cta}</p>
              </>}
              {researchWorkflow.currentStage === "OUTLINE" && <>
                <label htmlFor="outline-json-editor">Editable structured outline (JSON). Factual points must reference verified evidence claim IDs.</label>
                <textarea id="outline-json-editor" rows={18} value={outlineJson} onChange={(event) => setOutlineJson(event.target.value)} disabled={outlineLoading} style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0", fontFamily: "monospace" }} />
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                  <button type="button" onClick={() => generateOutline(false)} disabled={outlineLoading}>{outlineArtifact ? "Regenerate Outline" : "Generate SEO Outline"}</button>
                  {outlineArtifact && <button type="button" onClick={saveOutlineEdits} disabled={outlineLoading}>Save Edited Outline Version</button>}
                  <button type="button" onClick={() => generateOutline(true)} disabled={outlineLoading || !outlineArtifact || !outlineRevisionInstruction.trim()}>Request AI Revision</button>
                  <button type="button" onClick={approveOutline} disabled={outlineLoading || !outlineArtifact}>Approve Outline &amp; Continue</button>
                </div>
                <label htmlFor="outline-revision-input">Revision instructions</label>
                <textarea id="outline-revision-input" rows={3} maxLength={4000} value={outlineRevisionInstruction} onChange={(event) => setOutlineRevisionInstruction(event.target.value)} disabled={outlineLoading} placeholder="Describe SEO, structure, or evidence support changes." style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0" }} />
                {researchWorkflow.stages?.find((stage) => stage.stage === "OUTLINE")?.status === "RUNNING" && <button type="button" onClick={recoverOutline} disabled={outlineLoading}>Confirm stopped and recover outline generation</button>}
              </>}
              {outlineApproval && <p role="status">Outline version {outlineApproval.outlineVersion} is approved. Workflow advanced to DRAFT.</p>}
              {outlineHistory.length > 0 && <details><summary>Outline version history ({outlineHistory.length})</summary><ol>{outlineHistory.map((entry) => <li key={entry.version}>Version {entry.version} · {new Date(entry.createdAt).toLocaleString()} · SHA-256 {entry.contentSha256}</li>)}</ol></details>}
            </section>
          )}

          {researchUiEnabled && auth.user && creationMode === "staged" && researchWorkflow && workflowViewStage === "DRAFT" && stageProgress >= 4 && (
            <section aria-label="Stage 4 Article Draft Review" className="workflow-stage workflow-draft">
              <h3>Stage 4 — Article Draft</h3>
              <p role="status">Stage {stageProgress} of 7 · {researchWorkflow.currentStage === "DRAFT" ? "Draft review" : "Draft approved; awaiting Stage 5"}</p>
              <p className="composer-note">The draft uses the workflow’s saved article-writing prompt and approved outline. Factual citations link to approved evidence sources.</p>
              {draftError && <p role="alert" style={{ color: "crimson" }}>{draftError}</p>}
              {draftLoading && <p role="status">Loading or processing article draft…</p>}
              <button type="button" onClick={refreshDraft} disabled={draftLoading}>Reload Saved Draft</button>
              {draftInputs && <details><summary>Approved inputs (research v{draftInputs.research.version}, evidence v{draftInputs.evidence.version}, outline v{draftInputs.outline.version})</summary>
                <h4>Approved research</h4><pre style={{ whiteSpace: "pre-wrap" }}>{draftInputs.research.content}</pre>
                <h4>Verified evidence claims</h4>{draftInputs.evidence.claims.filter((claim) => claim.status === "VERIFIED").map((claim) => <p key={claim.id}>{claim.text} · {claim.sourceRefs?.map((ref) => ref.title || ref.sourceUrl || ref.sourceKey).join(", ")}</p>)}
                <h4>Approved outline</h4><pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(draftInputs.outline.outline, null, 2)}</pre>
              </details>}
              {draftArtifact && <>
                <p>Draft version {draftArtifact.version} · SHA-256 {draftArtifact.contentSha256} · {draftArtifact.metadata?.wordCount ?? "—"} words</p>
                <p><strong>Meta title:</strong> {draftArtifact.metadata?.metaTitle}</p><p><strong>Meta description:</strong> {draftArtifact.metadata?.metaDescription}</p>
                {draftArtifact.sources?.length > 0 && <details><summary>Evidence sources cited ({draftArtifact.sources.length})</summary><ul>{draftArtifact.sources.map((entry) => <li key={entry.evidenceSourceId}>{entry.evidenceSource?.title || entry.evidenceSource?.sourceKey} · {entry.citationCount} citation(s) {entry.evidenceSource?.sourceUrl && <a href={entry.evidenceSource.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}</li>)}</ul></details>}
                <h4>Article draft</h4><article className="workflow-draft__preview"><ReactMarkdown remarkPlugins={[remarkGfm]}>{draftMarkdown}</ReactMarkdown></article>
                {draftHistory.length > 1 && <details><summary>Draft version history and comparison ({draftHistory.length})</summary><ol>{draftHistory.map((item) => <li key={item.version}>
                  <p>Version {item.version} · {new Date(item.createdAt).toLocaleString()} · SHA-256 {item.contentSha256}</p>
                  {item.version !== draftArtifact.version && <details><summary>Compare version {item.version} with current</summary><div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}><pre style={{ whiteSpace: "pre-wrap", maxHeight: "420px", overflow: "auto" }}>{item.markdown}</pre><pre style={{ whiteSpace: "pre-wrap", maxHeight: "420px", overflow: "auto" }}>{draftArtifact.markdown}</pre></div></details>}
                </li>)}</ol></details>}
                {draftApproval && <p role="status">Draft version {draftApproval.draftVersion} approved. Workflow advanced to VALIDATION; validation has not run.</p>}
              </>}
              {researchWorkflow.currentStage === "DRAFT" && <>
                <label htmlFor="draft-markdown-editor">Editable article draft (Markdown)</label>
                <textarea id="draft-markdown-editor" rows={24} value={draftMarkdown} onChange={(event) => setDraftMarkdown(event.target.value)} disabled={draftLoading} style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0", fontFamily: "monospace" }} />
                <label htmlFor="draft-revision-input">AI revision instructions</label>
                <textarea id="draft-revision-input" rows={3} maxLength={4000} value={draftRevisionInstruction} onChange={(event) => setDraftRevisionInstruction(event.target.value)} disabled={draftLoading} placeholder="Describe the changes while preserving the approved outline and editorial rules." style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0" }} />
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                  <button type="button" onClick={() => generateDraft(false)} disabled={draftLoading}>{draftArtifact ? "Regenerate Draft" : "Generate Article Draft"}</button>
                  {draftArtifact && <><button type="button" onClick={saveDraft} disabled={draftLoading || draftMarkdown === draftArtifact.markdown}>Save Edited Version</button><button type="button" onClick={() => generateDraft(true)} disabled={draftLoading || !draftRevisionInstruction.trim()}>Request AI Revision</button><button type="button" onClick={approveDraft} disabled={draftLoading}>Approve Draft &amp; Continue</button></>}
                </div>
                {researchWorkflow.stages?.find((stage) => stage.stage === "DRAFT")?.status === "RUNNING" && <button type="button" onClick={recoverDraft} disabled={draftLoading}>Confirm stopped and recover draft generation</button>}
              </>}
            </section>
          )}

          {researchUiEnabled && auth.user && creationMode === "staged" && researchWorkflow && workflowViewStage === "VALIDATION" && stageProgress >= 5 && (
            <section aria-label="Stage 5 Validation Review" className="workflow-stage workflow-validation">
              <h3>Stage 5 — Article Quality, SEO &amp; Editorial Validation</h3>
              <p role="status">Stage {stageProgress} of 7 · {researchWorkflow.currentStage === "VALIDATION" ? "Review the persisted checks for the approved draft" : "Validation decision recorded; Stage 6 is unavailable until implemented"}</p>
              {validationError && <p role="alert">{validationError}</p>}
              {validationLoading && <p role="status">Loading or validating the saved article…</p>}
              <button type="button" onClick={refreshValidation} disabled={validationLoading}>Reload Saved Validation Report</button>
              {researchWorkflow.currentStage === "VALIDATION" && <button type="button" onClick={runValidation} disabled={validationLoading}>{validationReport ? "Run New Validation Version" : "Run Article Validation"}</button>}
              {validationReport && <>
                <h4>Validation report v{validationReport.version}</h4>
                <p>Bound to approved draft v{validationReport.draftVersion} · SHA-256 {validationReport.draftHash}</p>
                <p>Summary: {validationReport.report?.summary?.passed ?? 0} Passed · {validationReport.report?.summary?.failed ?? 0} Failed · {validationReport.report?.summary?.unverified ?? 0} Unverified · Overall: {validationReport.report?.overall?.replaceAll("_", " ")}</p>
                <p>Unverified checks need human review. This report does not claim factual truth or source availability without an actual check.</p>
                <div className="validation-report-list">
                  {(validationReport.report?.checks ?? []).map((item, index) => <article key={`${item.requirement}-${index}`} className="validation-report-item" style={{ padding: "12px", margin: "8px 0", border: "1px solid #ddd", borderRadius: "8px" }}>
                    <h4>{item.requirement} <span className={`check-status check-status--${item.status.toLowerCase()}`}>{item.status}</span></h4>
                    <p>{item.explanation}</p>
                    {item.evidence && <details><summary>Supporting evidence</summary><pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(item.evidence, null, 2)}</pre></details>}
                    {item.recommendedCorrection && <p><strong>Recommended correction:</strong> {item.recommendedCorrection}</p>}
                  </article>)}
                </div>
                {researchWorkflow.currentStage === "VALIDATION" && <button type="button" onClick={decideValidation} disabled={validationLoading || Boolean(validationDecision)}>Record Review &amp; Continue to Revision</button>}
                {validationDecision && <p role="status">Review decision recorded for report v{validationDecision.reportVersion}: {validationDecision.decision}. Workflow advanced to REVISION; failed and unverified checks remain in the saved report.</p>}
              </>}
              {validationHistory.length > 1 && <details><summary>Immutable validation history ({validationHistory.length})</summary><ol>{validationHistory.map((entry) => <li key={entry.version}>Report v{entry.version} · draft v{entry.draftVersion} · {entry.report?.summary?.passed ?? 0} passed, {entry.report?.summary?.failed ?? 0} failed, {entry.report?.summary?.unverified ?? 0} unverified · SHA-256 {entry.reportHash}</li>)}</ol></details>}
              {researchWorkflow.stages?.find((item) => item.stage === "VALIDATION")?.status === "RUNNING" && <button type="button" onClick={recoverValidation} disabled={validationLoading}>Confirm stopped and recover validation</button>}
            </section>
          )}

          </div>

          <div className="composer-wrap">
          {auth.user && !(researchUiEnabled && creationMode === "staged") && (
              <div className="creation-mode-switch" role="group" aria-label="Article creation mode">
                {researchUiEnabled && <button type="button" aria-pressed={creationMode === "staged"} onClick={() => setCreationMode("staged")}>Seven-stage workflow</button>}
                <button type="button" aria-pressed={creationMode === "legacy"} onClick={() => setCreationMode("legacy")}>Legacy / Quick Generate</button>
              </div>
            )}
            {creationMode === "legacy" || !auth.user ? <>
            <form className="composer" onSubmit={submitKeyword}>
              <label className="sr-only" htmlFor="keyword-input">Enter an article keyword</label>
              <textarea
                id="keyword-input"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                maxLength={200}
                rows={1}
                placeholder={
                  !auth.user
                    ? "Sign in to continue…"
                    : oneShotTestAvailable
                      ? "Enter: Legal Intake Software Implementation"
                    : generationStatus.generationEnabled
                      ? "Enter a keyword or article topic…"
                      : "AI generation is disabled"
                }
                disabled={
                  loading ||
                  auth.loading ||
                  !auth.user ||
                  (!generationStatus.generationEnabled && !oneShotTestAvailable)
                }
              />
              <div className="composer__bottom">
                <span className="composer__hint">Shift + Enter for a new line</span>
                <button
                  className={`send-button${oneShotTestAvailable ? " send-button--test" : ""}`}
                  type="submit"
                  disabled={
                    !keyword.trim() ||
                    loading ||
                    auth.loading ||
                    !auth.user ||
                    !canSubmitKeyword
                  }
                  aria-label={
                    loading
                      ? "Submitting keyword"
                      : oneShotTestAvailable
                        ? "Generate approved test article"
                        : "Submit keyword"
                  }
                >
                  {loading
                    ? <span className="send-button__spinner" />
                    : oneShotTestAvailable
                      ? "Generate approved test article"
                      : <Icon name="arrow" size={18} />}
                </button>
              </div>
            </form>
            {oneShotTestAvailable && (
              <p className="composer-note" role="status">
                LOCAL TEST MODE — one approved article attempt. Only “{oneShotTestKeyword}” is allowed. The result is a draft for human review.
              </p>
            )}
            <p className="composer-note">
              {generationStatus.generationMessage}
            </p>
            </> : (!researchWorkflow || (!researchDraft && !researchApproved)) ? <>
              <form className="composer" onSubmit={submitKeyword}>
                <label className="sr-only" htmlFor="keyword-input">Enter an article keyword</label>
                <textarea id="keyword-input" value={keyword} onChange={(event) => setKeyword(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} maxLength={200} rows={1} placeholder="Enter a keyword or article topic…" disabled={researchLoading || !auth.user || !researchUiEnabled} />
                <details className="composer-source-details" open={Boolean(researchError && !researchSourceText.trim())}>
                  <summary>Add source material <span>Required for research · paste notes or source text</span></summary>
                  <label className="sr-only" htmlFor="research-source-input">Required source material</label>
                  <textarea id="research-source-input" value={researchSourceText} onChange={(event) => setResearchSourceText(event.target.value)} placeholder="Paste source notes or document text (up to 80,000 characters)…" rows={3} maxLength={80000} disabled={researchLoading || Boolean(researchDraft) || researchApproved} />
                </details>
                <div className="composer__bottom">
                  <span className="composer__hint">Your topic and source are sent to the saved Stage 1 workflow.</span>
                  <button className="send-button send-button--test" type="submit" disabled={!keyword.trim() || researchLoading || !auth.user || !researchUiEnabled || Boolean(researchDraft) || researchApproved} aria-label={researchLoading ? "Generating research" : researchWorkflow ? "Retry research generation" : "Generate Research"}>
                    {researchLoading ? "Generating…" : "Generate Research"}
                  </button>
                </div>
              </form>
              {!researchUiEnabled && <p className="composer-note" role="status">The staged research workflow is unavailable in this deployment.</p>}
              {researchError && !researchWorkflow && <p role="alert" className="composer-note">{researchError}</p>}
            </> : <p className="composer-note" role="status">Your saved workflow is open above. Use the stage controls to review it, or choose Legacy / Quick Generate to create a separate direct article.</p>}
          </div>
        </section>
      </main>
    </div>
  );
}
