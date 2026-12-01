import test from "node:test";
import { eventually } from "@/lib/eventually.mjs";

// In Chromium a stream pipe with a pending read is a garbage-collection root, so an open pipe keeps the chat runtime
// it reaches, and every message of that chat, in memory (#308).
function watchOpenPipes() {
  const pipeTo = ReadableStream.prototype.pipeTo;
  let open = 0;
  ReadableStream.prototype.pipeTo = function (this: ReadableStream, ...args: Parameters<ReadableStream["pipeTo"]>) {
    open += 1;
    const piped = pipeTo.apply(this, args);
    piped.then(() => { open -= 1; }, () => { open -= 1; });
    return piped;
  };
  return { open: () => open, restore: () => { ReadableStream.prototype.pipeTo = pipeTo; } };
}

// The least of a DOM that react-dom needs to commit a Suspense fallback of null into a container.
class StubElement {
  nodeType = 1;
  nodeName = "DIV";
  tagName = "DIV";
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style = {};
  ownerDocument: unknown = null;
  addEventListener() {}
  removeEventListener() {}
  appendChild() {}
  removeChild() {}
  setAttribute() {}
  removeAttribute() {}
}

test("a chat render that never commits leaves no stream pipe open", async (t) => {
  const document = Object.assign(new StubElement(), { nodeType: 9, documentElement: new StubElement(), createElement: () => new StubElement() });
  const window = { document, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
  Object.assign(document, { defaultView: window });
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(() => {
    for (const name of ["window", "document", "IS_REACT_ACT_ENVIRONMENT"]) Reflect.deleteProperty(globalThis, name);
  });
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AssistantRuntimeProvider } = await import("@assistant-ui/react");
  const { useChatRuntime } = await import("@assistant-ui/react-ai-sdk");

  function Chat() {
    return <AssistantRuntimeProvider runtime={useChatRuntime({ id: "never-committed" })}>{null}</AssistantRuntimeProvider>;
  }
  // A sibling that never resolves keeps the boundary on its fallback, so React renders Chat and throws that render away.
  const pending = new Promise<never>(() => {});
  function Waiting(): never {
    throw pending;
  }

  const pipes = watchOpenPipes();
  t.after(pipes.restore);
  const root = createRoot(Object.assign(new StubElement(), { ownerDocument: document }) as unknown as HTMLElement);
  await React.act(async () => root.render(<React.Suspense fallback={null}><Chat /><Waiting /></React.Suspense>));
  await React.act(async () => root.unmount());
  await eventually(() => pipes.open(), (open) => open === 0, { timeoutMs: 2_000, what: "no open stream pipe once the chat that never committed is gone" });
});
