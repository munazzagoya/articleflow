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
                  {" "}Â· {message.validationReport.summary.passed ?? 0} passed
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
                  {check.message ? ` â€” ${check.message}` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
        {!isUser && message.requiresHumanReview && (
          <p className="composer-note" role="status">
            Local test draft â€” human review required. External research, citations, and keyword-volume data are unverified.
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

  // Stage 1 research
  const [researchWorkflow, setResearchWorkflow] = useState(null);
  const [researchDraft, setResearchDraft] = useState(null);
  const [researchSourceText, setResearchSourceText] = useState("");
  const [researchLoading, setResearchLoading] = useState(false);
  const [researchError, setResearchError] = useState("");
  const [researchApproved, setResearchApproved] = useState(false);
  const researchRequestRef = useRef(false);

  // Disabled until the staged backend is tested and enabled.
  const researchUiEnabled =
    import.meta.env.VITE_STAGED_RESEARCH_UI_ENABLED === "true";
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

    if (
      !researchUiEnabled ||
      !topic ||
      !researchSourceText.trim() ||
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

      setResearchApproved(
        run.workflow?.currentStage === "EVIDENCE"
      );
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

  const submitKeyword = async (event) => {
    event.preventDefault();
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
            Ã—
          </button>
        </div>

        <button className="new-chat-button" type="button" onClick={beginConversation}>
          <Icon name="plus" />
          <span>New conversation</span>
          <span className="new-chat-button__shortcut">âŒ˜ K</span>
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
                      {downloadingArticleId === article.id ? "Preparingâ€¦" : "Word"}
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
            <span className="topbar__title">{conversationId ? "Conversation" : "New article"}</span>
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
          <div className={`chat-scroll ${messages.length === 0 ? "chat-scroll--empty" : ""}`}>
            {messages.length === 0 ? (
              <div className="welcome">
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
                          ? "LOCAL TEST MODE â€” one approved article attempt."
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
                      {authSubmitting ? "Please waitâ€¦" : authMode === "register" ? "Create account" : "Sign in"}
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
                {auth.loading && <p className="welcome__copy">Checking your secure sign-inâ€¦</p>}
              </div>
            ) : (
              <div className="message-list" aria-live="polite">
                {messages.map((message) => (
                  <Message key={message.id} message={message} onOpenArticle={loadArticle} />
                ))}
                {loading && (
                  <div className="loading-row" role="status" aria-live="polite">
                    <span className="loading-row__spinner" />
                    <span>Connecting securely to article generationâ€¦</span>
                  </div>
                )}
                {historyLoading && (
                  <div className="loading-row" role="status">
                    <span className="loading-row__spinner" />
                    <span>Loading saved conversationâ€¦</span>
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
                      {downloadingArticleId === wordExportArticle.id ? "Preparing Word documentâ€¦" : "Download Word"}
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
                  <button type="button" onClick={() => setPageError("")} aria-label="Dismiss error">Ã—</button>
                </div>
              )}
            </div>
          </div>

          {researchUiEnabled && auth.user && (
            <section
              aria-label="Stage 1 Research"
              style={{
                padding: "16px",
                margin: "12px",
                border: "1px solid #999",
                borderRadius: "12px",
              }}
            >
              <h3>Stage 1 — Research Preview</h3>

              <p className="composer-note">
                Add source material for your article topic.
                Research requires your approval before Stage 2.
              </p>

              <label htmlFor="research-source-input">
                Source material
              </label>

              <textarea
                id="research-source-input"
                value={researchSourceText}
                onChange={(event) =>
                  setResearchSourceText(event.target.value)
                }
                placeholder="Paste source notes or source document text..."
                rows={5}
                maxLength={80000}
                disabled={
                  researchLoading ||
                  Boolean(researchDraft) ||
                  researchApproved
                }
                style={{
                  display: "block",
                  width: "100%",
                  boxSizing: "border-box",
                  margin: "8px 0",
                  padding: "10px",
                }}
              />

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "8px",
                }}
              >
                <button
                  type="button"
                  onClick={generateResearchPreview}
                  disabled={
                    researchLoading ||
                    !keyword.trim() ||
                    !researchSourceText.trim() ||
                    Boolean(researchDraft) ||
                    researchApproved
                  }
                >
                  {researchLoading
                    ? "Please wait..."
                    : "Generate Research Preview"}
                </button>

                {researchWorkflow?.id && (
                  <button
                    type="button"
                    onClick={refreshResearchPreview}
                    disabled={researchLoading}
                  >
                    Refresh Research Status
                  </button>
                )}
              </div>

              {researchError && (
                <p role="alert" style={{ color: "crimson" }}>
                  {researchError}
                </p>
              )}

              {researchDraft && (
                <div style={{ marginTop: "16px" }}>
                  <h4>Research Draft — Version {researchDraft.version}</h4>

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
                      disabled
                      title="Revision backend is not implemented yet"
                    >
                      Request Revision — Coming Soon
                    </button>
                  </div>
                </div>
              )}

              {researchApproved && (
                <p role="status">
                  Research approved. Stage 2 evidence verification
                  is pending implementation.
                </p>
              )}
            </section>
          )}

          <div className="composer-wrap">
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
                    ? "Sign in to continueâ€¦"
                    : oneShotTestAvailable
                      ? "Enter: Legal Intake Software Implementation"
                    : generationStatus.generationEnabled
                      ? "Enter a keyword or article topicâ€¦"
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
                LOCAL TEST MODE â€” one approved article attempt. Only â€œ{oneShotTestKeyword}â€ is allowed. The result is a draft for human review.
              </p>
            )}
            <p className="composer-note">
              {generationStatus.generationMessage}
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}

