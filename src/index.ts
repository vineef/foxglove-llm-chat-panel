import type {
  ExtensionContext,
  PanelExtensionContext,
  SettingsTreeField,
} from "@foxglove/extension";
import {
  ros1,
  ros2humble as ros2,
} from "@foxglove/rosmsg-msgs-common";
import DOMPurify from "dompurify";
import { marked } from "marked";

type Config = {
  promptTopic: string;
  responseTopic: string;
  rosVersion: string;

  fontSize: number;
  background: string;

  promptBackground: string;
  promptColor: string;
  promptLabel: string;

  responseBackground: string;
  responseColor: string;
  responseLabel: string;

  showTimestamp: boolean;
  renderMarkdown: boolean;
  maxMessages: number;
};

type Entry = {
  role: "prompt" | "response";
  text: string;
  sec: number;
  nsec: number;
  local: boolean;
};

type PendingEcho = {
  text: string;
  createdAt: number;
};

const DEFAULTS: Config = {
  promptTopic: "",
  responseTopic: "",
  rosVersion: "ros2",

  fontSize: 14,
  background: "#121619",

  promptBackground: "#7ecaff",
  promptColor: "#000000",
  promptLabel: "You",

  responseBackground: "#17212d",
  responseColor: "#edf2f7",
  responseLabel: "LLM",

  showTimestamp: true,
  renderMarkdown: true,
  maxMessages: 1000,
};

const MAX_PENDING_ECHOES = 1000;
const ECHO_TIMEOUT_MS = 15000;

function initPanel(context: PanelExtensionContext): () => void {
  const config: Config = { ...DEFAULTS };

  const saved = context.initialState as
    | Record<string, unknown>
    | undefined;

  if (saved && typeof saved === "object") {
    const keys = Object.keys(DEFAULTS) as (keyof Config)[];

    keys.forEach((key) => {
      if (typeof saved[key] === typeof DEFAULTS[key]) {
        Object.assign(config, { [key]: saved[key] });
      }
    });
  }

  function normalizeConfig(): void {
    config.promptTopic = config.promptTopic.trim();
    config.responseTopic = config.responseTopic.trim();

    config.rosVersion =
      config.rosVersion === "ros1" ? "ros1" : "ros2";

    config.fontSize = Number.isFinite(config.fontSize)
      ? Math.max(8, Math.min(40, config.fontSize))
      : DEFAULTS.fontSize;

    config.maxMessages = Number.isFinite(config.maxMessages)
      ? Math.max(
        1,
        Math.min(10000, Math.floor(config.maxMessages)),
      )
      : DEFAULTS.maxMessages;
  }

  normalizeConfig();

  let entries: Entry[] = [];
  let pendingEchoes: PendingEcho[] = [];
  let topics: string[] = [];

  let following = true;
  let disposed = false;
  let advertisedTopic: string | undefined;
  let errorText = "";
  let scrollFrame: number | undefined;

  // --------------------------------------------------
  // Panel layout
  // --------------------------------------------------

  const root = document.createElement("div");
  root.style.cssText = `
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    color: #e6edf3;
    font-family: system-ui, sans-serif;
  `;

  const markdownStyles = document.createElement("style");
  markdownStyles.textContent = `
    .llm-chat-markdown {
      white-space: normal;
      overflow-wrap: anywhere;
      line-height: 1.6;
      user-select: text;
    }

    .llm-chat-markdown > :first-child {
      margin-top: 0;
    }

    .llm-chat-markdown > :last-child {
      margin-bottom: 0;
    }

    .llm-chat-markdown p {
      margin: 0.65em 0;
    }

    .llm-chat-markdown h1,
    .llm-chat-markdown h2,
    .llm-chat-markdown h3,
    .llm-chat-markdown h4,
    .llm-chat-markdown h5,
    .llm-chat-markdown h6 {
      margin: 1em 0 0.5em;
      line-height: 1.3;
    }

    .llm-chat-markdown h1 { font-size: 1.6em; }
    .llm-chat-markdown h2 { font-size: 1.35em; }
    .llm-chat-markdown h3 { font-size: 1.15em; }

    .llm-chat-markdown pre {
      box-sizing: border-box;
      max-width: 100%;
      overflow-x: auto;
      padding: 12px;
      background: #00000035;
      border: 1px solid #ffffff20;
      border-radius: 7px;
      white-space: pre;
      tab-size: 4;
    }

    .llm-chat-markdown code {
      font-family: Consolas, "Courier New", monospace;
      font-size: 0.92em;
    }

    .llm-chat-markdown :not(pre) > code {
      padding: 0.12em 0.35em;
      background: #00000030;
      border-radius: 4px;
      white-space: break-spaces;
    }

    .llm-chat-markdown pre code {
      padding: 0;
      background: none;
    }

    .llm-chat-markdown ul,
    .llm-chat-markdown ol {
      padding-left: 1.6em;
    }

    .llm-chat-markdown li {
      margin: 0.25em 0;
    }

    .llm-chat-markdown blockquote {
      margin: 0.8em 0;
      padding: 0.2em 1em;
      border-left: 3px solid #8da9cc;
      background: #ffffff08;
    }

    .llm-chat-markdown table {
      display: block;
      max-width: 100%;
      overflow-x: auto;
      border-collapse: collapse;
      margin: 0.8em 0;
    }

    .llm-chat-markdown th,
    .llm-chat-markdown td {
      padding: 7px 10px;
      border: 1px solid #ffffff30;
      text-align: left;
    }

    .llm-chat-markdown th {
      background: #ffffff10;
    }

    .llm-chat-markdown a {
      color: #9ecbff;
      text-decoration: underline;
    }

    .llm-chat-markdown hr {
      border: 0;
      border-top: 1px solid #ffffff30;
      margin: 1em 0;
    }
  `;

  const toolbar = document.createElement("div");
  toolbar.style.cssText = `
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border-bottom: 1px solid #38404b;
  `;

  function makeButton(label: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.style.cssText = `
      padding: 7px 12px;
      background: #263344;
      color: #edf2f7;
      border: 1px solid #52637a;
      border-radius: 6px;
      cursor: pointer;
      font: 12px system-ui, sans-serif;
    `;
    return button;
  }

  const clearButton = makeButton("Clear");
  const followButton = makeButton("Jump to latest");

  const status = document.createElement("div");
  status.style.cssText = `
    flex: 1 1 140px;
    min-width: 0;
    font-size: 11px;
    overflow-wrap: anywhere;
    color: #aab7c7;
  `;

  toolbar.append(status, clearButton, followButton);

  const history = document.createElement("div");
  history.style.cssText = `
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-anchor: none;
    padding: 12px;
  `;

  const composer = document.createElement("div");
  composer.style.cssText = `
    display: flex;
    gap: 8px;
    align-items: stretch;
    padding: 10px;
    border-top: 1px solid #38404b;
  `;

  const input = document.createElement("textarea");
  input.rows = 1;
  input.setAttribute("aria-label", "Prompt for the model");
  input.placeholder =
    "Type a prompt… Enter sends; Shift+Enter adds a new line.";

  input.style.cssText = `
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    resize: none;
    max-height: 240px;
    padding: 6px 10px;
    background: #1b222c;
    color: #edf2f7;
    border: 1px solid #52637a;
    border-radius: 8px;
    font-family: inherit;
    line-height: 1.45;
  `;

  const sendButton = makeButton("Send");

  composer.append(input, sendButton);
  root.append(markdownStyles, toolbar, history, composer);

  context.panelElement.replaceChildren(root);

  // --------------------------------------------------
  // State and scrolling
  // --------------------------------------------------

  function invalidTopics(): boolean {
    return (
      config.promptTopic !== "" &&
      config.promptTopic === config.responseTopic
    );
  }

  function updateStatus(): void {
    const publishingSupported =
      context.advertise != undefined && context.publish != undefined;

    let message = errorText;

    if (!message && invalidTopics()) {
      message = "Prompt and response must use different topics.";
    }

    if (!message && !config.promptTopic) {
      message =
        "Set the prompt topic in the panel settings.";
    }

    if (!message && !config.responseTopic) {
      message =
        "Set the response topic in the panel settings.";
    }

    if (!message && !publishingSupported) {
      message =
        "This data source does not support publishing.";
    }

    status.textContent =
      message ||
      `${entries.length}/${config.maxMessages} messages · ` +
      (following ? "Following" : "Browsing history");

    status.style.color = message ? "#efc578" : "#aab7c7";

    sendButton.disabled =
      !publishingSupported ||
      !config.promptTopic ||
      invalidTopics() ||
      input.value.trim().length === 0;

    sendButton.style.opacity = sendButton.disabled ? "0.45" : "1";

    followButton.disabled = following;
    followButton.style.opacity = following ? "0.45" : "1";
  }

  function cancelScroll(): void {
    if (scrollFrame != undefined) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = undefined;
    }
  }

  function scrollToBottom(): void {
    cancelScroll();

    history.scrollTop = history.scrollHeight;

    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = undefined;

      if (!disposed && following) {
        history.scrollTop = history.scrollHeight;
      }
    });
  }

  // Fits the height to the content; the field's max-height caps the growth.
  function resizeInput(): void {
    input.style.height = "auto";

    // scrollHeight is 0 while the panel is not visible.
    if (input.scrollHeight > 0) {
      const border = input.offsetHeight - input.clientHeight;
      input.style.height = `${input.scrollHeight + border}px`;
    }

    if (following) {
      scrollToBottom();
    }
  }

  function applyAppearance(): void {
    root.style.backgroundColor = config.background;
    input.style.fontSize = `${config.fontSize}px`;
    resizeInput();
  }

  // --------------------------------------------------
  // Markdown and message bubbles
  // --------------------------------------------------

  function renderMarkdown(
    element: HTMLDivElement,
    source: string,
  ): void {
    element.className = "llm-chat-markdown";
    element.style.whiteSpace = "normal";

    const html = marked.parse(source, {
      async: false,
      gfm: true,
      breaks: true,
    });

    element.innerHTML = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "img",
        "video",
        "audio",
        "iframe",
        "style",
        "form",
        "input",
        "button",
      ],
      FORBID_ATTR: ["style"],
    });

    // Uses forEach to avoid depending on DOM.Iterable.
    element
      .querySelectorAll<HTMLAnchorElement>("a[href]")
      .forEach((anchor) => {
        const href = anchor.getAttribute("href") ?? "";

        if (!/^https?:\/\//i.test(href)) {
          anchor.removeAttribute("href");
          return;
        }

        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
      });
  }

  function createBubble(entry: Entry): HTMLDivElement {
    const prompt = entry.role === "prompt";

    const row = document.createElement("div");
    row.style.cssText = `
      display: flex;
      justify-content: ${prompt ? "flex-end" : "flex-start"};
      padding-bottom: 14px;
    `;

    const bubble = document.createElement("div");
    bubble.style.cssText = `
      box-sizing: border-box;
      min-width: 0;
      max-width: 88%;
      padding: 11px 14px;
      border: 1px solid #ffffff20;
      border-radius: ${prompt ? "14px 14px 4px 14px" : "14px 14px 14px 4px"
      };
    `;

    bubble.style.backgroundColor = prompt
      ? config.promptBackground
      : config.responseBackground;

    bubble.style.color = prompt
      ? config.promptColor
      : config.responseColor;

    const header = document.createElement("div");
    header.style.cssText = `
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      align-items: baseline;
      margin-bottom: 7px;
      font-size: 11px;
      opacity: 0.8;
    `;

    const author = document.createElement("span");
    author.textContent = prompt
      ? config.promptLabel
      : config.responseLabel;
    author.style.fontWeight = "600";

    header.append(author);

    if (config.showTimestamp) {
      const timestamp = document.createElement("span");

      timestamp.textContent =
        `${entry.sec}.` +
        String(entry.nsec).padStart(9, "0");

      timestamp.title = entry.local
        ? "Local send time; does not confirm the model received it"
        : "Receive time from the data source";

      timestamp.style.fontFamily = "Consolas, monospace";
      header.append(timestamp);
    }

    const text = document.createElement("div");
    text.style.cssText = `
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      line-height: 1.55;
      user-select: text;
      tab-size: 4;
    `;
    text.style.fontSize = `${config.fontSize}px`;

    if (!prompt && config.renderMarkdown) {
      renderMarkdown(text, entry.text);
    } else {
      text.textContent = entry.text;
    }

    bubble.append(header, text);
    row.append(bubble);

    return row;
  }

  function redrawHistory(): void {
    const previousTop = history.scrollTop;
    const fragment = document.createDocumentFragment();

    entries.forEach((entry) => {
      fragment.append(createBubble(entry));
    });

    history.replaceChildren(fragment);

    if (following) {
      scrollToBottom();
    } else {
      history.scrollTop = previousTop;
    }
  }

  function trimHistory(): void {
    const excess = entries.length - config.maxMessages;

    if (excess <= 0) {
      return;
    }

    entries.splice(0, excess);

    let removedHeight = 0;

    for (let index = 0; index < excess; index++) {
      const first = history.firstElementChild;

      if (!first) {
        break;
      }

      removedHeight += first.getBoundingClientRect().height;
      first.remove();
    }

    if (!following) {
      history.scrollTop = Math.max(
        0,
        history.scrollTop - removedHeight,
      );
    }
  }

  function clearHistory(): void {
    cancelScroll();
    entries = [];
    history.replaceChildren();
    following = true;
    errorText = "";
    updateStatus();
  }

  // --------------------------------------------------
  // Local echo and deduplication
  // --------------------------------------------------

  function prunePendingEchoes(): void {
    const now = Date.now();

    pendingEchoes = pendingEchoes.filter(
      (item) => now - item.createdAt < ECHO_TIMEOUT_MS,
    );

    if (pendingEchoes.length > MAX_PENDING_ECHOES) {
      pendingEchoes.splice(
        0,
        pendingEchoes.length - MAX_PENDING_ECHOES,
      );
    }
  }

  function consumePendingEcho(text: string): boolean {
    prunePendingEchoes();

    const index = pendingEchoes.findIndex(
      // Ignores trailing spaces: the echo may carry the padding added in sendPrompt.
      (item) => item.text.replace(/\s+$/, "") === text.replace(/\s+$/, ""),
    );

    if (index < 0) {
      return false;
    }

    pendingEchoes.splice(index, 1);
    return true;
  }

  // --------------------------------------------------
  // Subscribing and publishing
  // --------------------------------------------------

  function releasePublisher(): void {
    if (!advertisedTopic) {
      return;
    }

    try {
      context.unadvertise?.(advertisedTopic);
    } catch {
      // Can happen when the connection is already closed.
    }

    advertisedTopic = undefined;
  }

  function subscribe(): void {
    const selected = Array.from(
      new Set(
        [config.promptTopic, config.responseTopic].filter(Boolean),
      ),
    );

    context.subscribe(
      selected.map((topic) => ({ topic })),
    );
  }

  function sendPrompt(): void {
    const text = input.value;

    if (
      !text.trim() ||
      !config.promptTopic ||
      invalidTopics()
    ) {
      return;
    }

    const advertise = context.advertise?.bind(context);
    const publish = context.publish?.bind(context);

    if (!advertise || !publish) {
      errorText = "The current connection does not support publishing.";
      updateStatus();
      return;
    }

    const pending: PendingEcho = {
      text,
      createdAt: Date.now(),
    };

    try {
      if (advertisedTopic !== config.promptTopic) {
        releasePublisher();

        const isRos1 = config.rosVersion === "ros1";

        const schemaName = isRos1
          ? "std_msgs/String"
          : "std_msgs/msg/String";

        const definition = isRos1
          ? ros1["std_msgs/String"]
          : ros2["std_msgs/String"];

        advertise(config.promptTopic, schemaName, {
          datatypes: new Map([
            ["std_msgs/String", definition],
            ["std_msgs/msg/String", definition],
          ]),
        });

        advertisedTopic = config.promptTopic;
      }

      prunePendingEchoes();
      pendingEchoes.push(pending);

      // Workaround: when publishing on ROS 2, the text arrives truncated by
      // one byte for each extra UTF-8 byte (e.g. accented letters). The
      // likely cause is the serializer using text.length as the size. The
      // trailing spaces get cut off instead of the last letters.
      const extraBytes =
        config.rosVersion === "ros2"
          ? new TextEncoder().encode(text).length - text.length
          : 0;

      publish(config.promptTopic, {
        data: text + " ".repeat(extraBytes),
      });
    } catch (error) {
      pendingEchoes = pendingEchoes.filter(
        (item) => item !== pending,
      );

      releasePublisher();

      errorText =
        "Failed to publish: " +
        (error instanceof Error ? error.message : String(error));

      updateStatus();
      return;
    }

    const now = Date.now();

    const entry: Entry = {
      role: "prompt",
      text,
      sec: Math.floor(now / 1000),
      nsec: (now % 1000) * 1_000_000,
      local: true,
    };

    entries.push(entry);
    history.append(createBubble(entry));
    trimHistory();

    input.value = "";
    resizeInput();
    errorText = "";
    following = true;

    scrollToBottom();
    input.focus();
    updateStatus();
  }

  // --------------------------------------------------
  // Native Foxglove settings
  // --------------------------------------------------

  function refreshSettings(): void {
    function topicField(
      label: string,
      value: string,
    ): SettingsTreeField {
      return {
        label,
        input: "autocomplete",
        value,
        items: topics,
      };
    }

    function colorField(
      label: string,
      value: string,
    ): SettingsTreeField {
      return {
        label,
        input: "rgb",
        value,
        hideClearButton: true,
      };
    }

    context.updatePanelSettingsEditor({
      nodes: {
        topics: {
          label: "Topics and publishing",
          fields: {
            promptTopic: topicField(
              "Prompt",
              config.promptTopic,
            ),
            responseTopic: topicField(
              "Response",
              config.responseTopic,
            ),
            rosVersion: {
              label: "Publish type",
              input: "select",
              value: config.rosVersion,
              options: [
                {
                  label: "ROS 2 · std_msgs/msg/String",
                  value: "ros2",
                },
                {
                  label: "ROS 1 · std_msgs/String",
                  value: "ros1",
                },
              ],
            },
          },
        },

        appearance: {
          label: "Appearance",
          fields: {
            fontSize: {
              label: "Font size",
              input: "number",
              value: config.fontSize,
              min: 8,
              max: 40,
              step: 1,
            },
            background: colorField(
              "Panel background",
              config.background,
            ),
            showTimestamp: {
              label: "Show timestamps",
              input: "boolean",
              value: config.showTimestamp,
            },
            renderMarkdown: {
              label: "Markdown in responses",
              input: "boolean",
              value: config.renderMarkdown,
            },
          },
        },

        prompt: {
          label: "Prompt messages",
          fields: {
            promptLabel: {
              label: "Name",
              input: "string",
              value: config.promptLabel,
            },
            promptBackground: colorField(
              "Bubble background",
              config.promptBackground,
            ),
            promptColor: colorField(
              "Text color",
              config.promptColor,
            ),
          },
        },

        response: {
          label: "Response messages",
          fields: {
            responseLabel: {
              label: "Name",
              input: "string",
              value: config.responseLabel,
            },
            responseBackground: colorField(
              "Bubble background",
              config.responseBackground,
            ),
            responseColor: colorField(
              "Text color",
              config.responseColor,
            ),
          },
        },

        history: {
          label: "History",
          fields: {
            maxMessages: {
              label: "Maximum messages",
              input: "number",
              value: config.maxMessages,
              min: 1,
              max: 10000,
              step: 100,
            },
          },
        },
      },

      actionHandler: (action) => {
        if (action.action !== "update") {
          return;
        }

        const key = action.payload.path[1];

        if (
          !key ||
          !Object.prototype.hasOwnProperty.call(DEFAULTS, key)
        ) {
          return;
        }

        const configKey = key as keyof Config;
        const value = action.payload.value;

        if (typeof value !== typeof DEFAULTS[configKey]) {
          return;
        }

        Object.assign(config, { [configKey]: value });
        normalizeConfig();

        const topicsChanged =
          configKey === "promptTopic" ||
          configKey === "responseTopic";

        if (topicsChanged || configKey === "rosVersion") {
          releasePublisher();
          errorText = "";
        }

        if (topicsChanged) {
          pendingEchoes = [];
          clearHistory();
          subscribe();
        }

        context.saveState({ ...config });

        applyAppearance();
        trimHistory();
        redrawHistory();
        refreshSettings();
        updateStatus();
      },
    });
  }

  // --------------------------------------------------
  // UI events
  // --------------------------------------------------

  clearButton.onclick = clearHistory;

  followButton.onclick = () => {
    following = true;
    scrollToBottom();
    updateStatus();
  };

  sendButton.onclick = sendPrompt;

  input.oninput = () => {
    resizeInput();
    updateStatus();
  };

  input.onkeydown = (event) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.isComposing
    ) {
      event.preventDefault();
      event.stopPropagation();
      sendPrompt();
    }
  };

  history.onscroll = () => {
    const distance =
      history.scrollHeight -
      history.scrollTop -
      history.clientHeight;

    following = distance < 30;

    if (!following) {
      cancelScroll();
    }

    updateStatus();
  };

  // --------------------------------------------------
  // Receiving messages
  // --------------------------------------------------

  context.onRender = (renderState, done) => {
    try {
      if (renderState.topics != undefined) {
        const nextTopics = renderState.topics
          .map((topic) => topic.name)
          .sort();

        const topicsChanged =
          nextTopics.length !== topics.length ||
          nextTopics.some(
            (topic, index) => topic !== topics[index],
          );

        if (topicsChanged) {
          topics = nextTopics;
          refreshSettings();
        }
      }

      if (renderState.didSeek === true) {
        pendingEchoes = [];
        clearHistory();
      }

      prunePendingEchoes();

      let added = false;

      if (!invalidTopics()) {
        for (const event of renderState.currentFrame ?? []) {
          let role: Entry["role"];

          if (
            config.promptTopic &&
            event.topic === config.promptTopic
          ) {
            role = "prompt";
          } else if (
            config.responseTopic &&
            event.topic === config.responseTopic
          ) {
            role = "response";
          } else {
            continue;
          }

          const message = event.message;

          if (
            typeof message !== "object" ||
            message == null ||
            !("data" in message) ||
            typeof message.data !== "string"
          ) {
            errorText =
              "Message ignored: a data field of type string is required.";
            continue;
          }

          if (
            role === "prompt" &&
            consumePendingEcho(message.data)
          ) {
            continue;
          }

          const entry: Entry = {
            role,
            text: message.data,
            sec: event.receiveTime.sec,
            nsec: event.receiveTime.nsec,
            local: false,
          };

          entries.push(entry);
          history.append(createBubble(entry));
          added = true;
        }
      }

      trimHistory();

      if (added && following) {
        scrollToBottom();
      }

      updateStatus();
    } catch (error) {
      errorText =
        "Failed to display messages: " +
        (error instanceof Error ? error.message : String(error));

      updateStatus();
    } finally {
      done();
    }
  };

  context.watch("topics");
  context.watch("currentFrame");
  context.watch("didSeek");

  applyAppearance();
  refreshSettings();
  subscribe();
  updateStatus();

  // --------------------------------------------------
  // Cleanup when the panel is closed
  // --------------------------------------------------

  return () => {
    disposed = true;

    cancelScroll();
    releasePublisher();

    context.onRender = undefined;
    context.unsubscribeAll();

    clearButton.onclick = null;
    followButton.onclick = null;
    sendButton.onclick = null;

    input.oninput = null;
    input.onkeydown = null;
    history.onscroll = null;

    entries = [];
    pendingEchoes = [];

    root.remove();
  };
}

export function activate(
  extensionContext: ExtensionContext,
): void {
  extensionContext.registerPanel({
    name: "LLM Chat",
    initPanel,
  });
}