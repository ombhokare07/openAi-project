import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const examples = {
  "hindi-to-english": [
    { label: "Everyday", text: "आज मौसम बहुत अच्छा है।" },
    { label: "Travel", text: "क्या आप मुझे रेलवे स्टेशन का रास्ता बता सकते हैं?" },
    { label: "Work", text: "मैं आपको कल सुबह तक पूरी जानकारी भेज दूँगा।" },
  ],
  "english-to-marathi": [
    { label: "Everyday", text: "The weather is very nice today." },
    { label: "Travel", text: "Could you tell me how to get to the railway station?" },
    { label: "Work", text: "I will send you all the details by tomorrow morning." },
  ],
};

type TranslationDirection = keyof typeof examples;

type ChatMessage = {
  role: "user" | "assistant";
  text: string;
  steps?: AgentStep[];
};

type AgentStep = {
  tool: string;
  summary: string;
};

function isAgentStep(value: unknown): value is AgentStep {
  return (
    typeof value === "object" &&
    value !== null &&
    "tool" in value &&
    typeof value.tool === "string" &&
    "summary" in value &&
    typeof value.summary === "string"
  );
}

function App() {
  const [activeView, setActiveView] = useState<"chat" | "translate">("chat");
  const [translationDirection, setTranslationDirection] =
    useState<TranslationDirection>("hindi-to-english");
  const [text, setText] = useState("");
  const [translation, setTranslation] = useState("");
  const [error, setError] = useState("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [chatDraft, setChatDraft] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatError, setChatError] = useState("");
  const [isChatLoading, setIsChatLoading] = useState(false);
  const isEnglishMarathi = translationDirection === "english-to-marathi";
  const sourceLanguage = isEnglishMarathi ? "English" : "Hindi";
  const targetLanguage = isEnglishMarathi ? "Marathi" : "English";

  async function translate() {
    const input = text.trim();
    if (!input || isTranslating) return;

    setIsTranslating(true);
    setError("");
    setTranslation("");
    setCopied(false);

    try {
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: input, direction: translationDirection }),
      });
      const result: unknown = await response.json();

      if (!response.ok) {
        const message =
          typeof result === "object" &&
          result !== null &&
          "error" in result &&
          typeof result.error === "string"
            ? result.error
            : "Translation failed. Please try again.";
        throw new Error(message);
      }

      if (
        typeof result !== "object" ||
        result === null ||
        !("translation" in result) ||
        typeof result.translation !== "string"
      ) {
        throw new Error("The translation response was invalid. Please try again.");
      }

      setTranslation(result.translation);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Something went wrong. Please try again.",
      );
    } finally {
      setIsTranslating(false);
    }
  }

  async function copyTranslation() {
    if (!translation) return;
    try {
      await navigator.clipboard.writeText(translation);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy the translation. Please select and copy it instead.");
    }
  }

  function clearText() {
    setText("");
    setTranslation("");
    setError("");
    setCopied(false);
  }

  async function sendChatMessage(rawMessage: string) {
    const input = rawMessage.trim();
    if (!input || isChatLoading) return;

    setChatMessages((current) => [...current, { role: "user", text: input }]);
    setChatDraft("");
    setChatError("");
    setIsChatLoading(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [...chatMessages.slice(-2), { role: "user", text: input }],
        }),
      });
      const result: unknown = await response.json();

      if (!response.ok) {
        const message =
          typeof result === "object" &&
          result !== null &&
          "error" in result &&
          typeof result.error === "string"
            ? result.error
            : "The request failed. Please try again.";
        throw new Error(message);
      }

      if (
        typeof result !== "object" ||
        result === null ||
        !("text" in result) ||
        typeof result.text !== "string" ||
        !result.text.trim() ||
        !("steps" in result) ||
        !Array.isArray(result.steps) ||
        !result.steps.every(isAgentStep)
      ) {
        throw new Error("The assistant returned an empty or invalid response.");
      }

      setChatMessages((current) => [
        ...current,
        { role: "assistant", text: result.text, steps: result.steps },
      ]);
    } catch (caught) {
      setChatError(
        caught instanceof Error
          ? caught.message
          : "Something went wrong. Please try again.",
      );
    } finally {
      setIsChatLoading(false);
    }
  }

  function startNewChat() {
    setChatMessages([]);
    setChatDraft("");
    setChatError("");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="OpenAI Studio home">
          Agent Studio
        </a>
        <nav className="view-switch" aria-label="Choose a tool">
          <button
            className={activeView === "chat" ? "view-tab active" : "view-tab"}
            type="button"
            aria-pressed={activeView === "chat"}
            onClick={() => setActiveView("chat")}
          >
            Agent
          </button>
          <button
            className={activeView === "translate" ? "view-tab active" : "view-tab"}
            type="button"
            aria-pressed={activeView === "translate"}
            onClick={() => setActiveView("translate")}
          >
            Translator
          </button>
        </nav>
      </header>

      {activeView === "chat" ? (
        <section className="chat-panel" aria-label="Agent conversation">
          <div className="chat-panel-header">
            <span>Agent conversation · read-only tools</span>
            <button
              className="plain-button"
              type="button"
              disabled={isChatLoading}
              onClick={startNewChat}
            >
              New conversation
            </button>
          </div>

          <div
            className="chat-history"
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
          >
            {chatMessages.length === 0 && !isChatLoading ? (
              <div className="chat-welcome">
                <h1>What would you like to get done?</h1>
                <p>I can plan tasks and use read-only tools for calculations, word counts, and the current date. External actions are not enabled.</p>
                <div className="chat-suggestions">
                  {["Calculate 18% of 240", "What time is it in UTC?", "Help me plan a study routine"].map((suggestion) => (
                    <button
                      className="suggestion"
                      key={suggestion}
                      type="button"
                      onClick={() => setChatDraft(suggestion)}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              chatMessages.map((message, index) => (
                <article className={`chat-message ${message.role}`} key={`${index}-${message.role}`}>
                  <span className="message-author">
                    {message.role === "user" ? "You" : "Agent"}
                  </span>
                  <p>{message.text}</p>
                  {message.steps && message.steps.length > 0 && (
                    <div className="agent-steps" aria-label="Agent actions">
                      <span className="agent-steps-heading">Actions taken</span>
                      <ul>
                        {message.steps.map((step, stepIndex) => (
                          <li key={`${step.tool}-${stepIndex}`}>
                            <span>{step.tool.replaceAll("_", " ")}</span>
                            {step.summary}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </article>
              ))
            )}
            {isChatLoading && (
              <p className="responding" aria-label="Agent is planning and responding">
                Planning and choosing tools…
              </p>
            )}
          </div>

          {chatError && <p className="chat-error" role="alert">{chatError}</p>}

          <form
            className="chat-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void sendChatMessage(chatDraft);
            }}
          >
            <label className="sr-only" htmlFor="chat-prompt">Message the assistant</label>
            <textarea
              id="chat-prompt"
              rows={1}
              maxLength={4000}
              value={chatDraft}
              placeholder="Describe a task for the agent"
              onChange={(event) => setChatDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="chat-composer-footer">
              <span>Enter to send · Shift + Enter for a new line</span>
              <button
                className="send-button"
                type="submit"
                disabled={!chatDraft.trim() || isChatLoading}
              >
                Send
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section className="translator" aria-labelledby="translator-title">
          <header className="translator-heading">
            <h1 id="translator-title">{sourceLanguage} to {targetLanguage}</h1>
            <p>Enter text below to see its translation.</p>
          </header>

          <div className="direction-switch" role="group" aria-label="Translation direction">
            <button
              className={isEnglishMarathi ? "" : "active"}
              type="button"
              aria-pressed={!isEnglishMarathi}
              onClick={() => {
                setTranslationDirection("hindi-to-english");
                setTranslation("");
                setError("");
                setCopied(false);
              }}
            >
              Hindi to English
            </button>
            <button
              className={isEnglishMarathi ? "active" : ""}
              type="button"
              aria-pressed={isEnglishMarathi}
              onClick={() => {
                setTranslationDirection("english-to-marathi");
                setTranslation("");
                setError("");
                setCopied(false);
              }}
            >
              English to Marathi
            </button>
          </div>

          <div className="language-bar" aria-label="Translation direction">
            <span>{sourceLanguage}</span>
            <span className="language-separator">to</span>
            <span>{targetLanguage}</span>
          </div>

          <div className="translation-columns">
            <div className="translation-pane source-pane">
              <label className="sr-only" htmlFor="source-text">
                {sourceLanguage} text to translate
              </label>
              <textarea
                id="source-text"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setError("");
                }}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    void translate();
                  }
                }}
                maxLength={4000}
                placeholder={isEnglishMarathi ? "Type in English" : "यहाँ हिंदी में लिखें"}
                lang={isEnglishMarathi ? "en" : "hi"}
              />
              <div className="pane-footer">
                <span className="character-count">{text.length} / 4,000</span>
                {text && (
                  <button className="plain-button" type="button" onClick={clearText}>
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="translation-pane result-pane" aria-live="polite">
              {isTranslating ? (
                <p className="result-placeholder">Translating…</p>
              ) : translation ? (
                <>
                  <p className="translated-text">{translation}</p>
                  <div className="pane-footer">
                    <span className="result-label">{targetLanguage} translation</span>
                    <button className="plain-button" type="button" onClick={() => void copyTranslation()}>
                      {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </>
              ) : (
                <p className="result-placeholder">The translation will appear here.</p>
              )}
            </div>
          </div>

          {error && <p className="error-message" role="alert">{error}</p>}

          <div className="translator-footer">
            <span>Ctrl + Enter to translate</span>
            <button
              className="translate-button"
              type="button"
              disabled={!text.trim() || isTranslating}
              onClick={() => void translate()}
            >
              {isTranslating ? "Translating…" : "Translate"}
            </button>
          </div>

          <section className="examples" aria-label={`Example ${sourceLanguage} phrases`}>
            <h2>Examples</h2>
            <div className="example-list">
              {examples[translationDirection].map((example) => (
                <button
                  className="example-button"
                  key={example.label}
                  type="button"
                  onClick={() => {
                    setText(example.text);
                    setTranslation("");
                    setError("");
                  }}
                >
                  <span>{example.label}</span>
                  {example.text}
                </button>
              ))}
            </div>
          </section>
        </section>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
