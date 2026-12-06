import { useEffect, useState } from 'react';

import type { MermaidFrameWindow, MermaidRenderer } from '@/mermaid-frame';

let renderer: Promise<MermaidRenderer> | undefined;

function loadMermaid() {
  return (renderer ??= new Promise<MermaidRenderer>((resolve, reject) => {
    // Mermaid measures diagrams in the DOM. The frame's policy blocks resource loads during that step.
    const frame = document.createElement('iframe');
    frame.src = './mermaid.html';
    frame.title = 'Mermaid renderer';
    frame.tabIndex = -1;
    frame.className = 'pointer-events-none invisible fixed -left-[10000px] top-0';
    frame.setAttribute('aria-hidden', 'true');
    const fail = () => {
      frame.remove();
      reject(new Error('Mermaid renderer did not load'));
    };
    frame.addEventListener('error', fail, { once: true });
    frame.addEventListener(
      'load',
      () => {
        const render = (frame.contentWindow as MermaidFrameWindow | null)?.renderMermaid;
        if (render) resolve(render);
        else fail();
      },
      { once: true },
    );
    document.body.append(frame);
  }));
}

export function MermaidDiagram({ source }: { source: string }) {
  const [image, setImage] = useState<string | null>();

  useEffect(() => {
    let cancelled = false;
    const render = async () => {
      const renderMermaid = await loadMermaid();
      if (cancelled) return;
      const svg = await renderMermaid(source);
      if (!cancelled) setImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    };
    void render().catch(() => {
      if (!cancelled) setImage(null);
    });
    return () => {
      cancelled = true;
    };
  }, [source]);

  if (image === undefined) return <p role="status">Rendering Mermaid diagram…</p>;
  if (image === null) {
    return (
      <>
        <p role="status">Could not render Mermaid diagram.</p>
        <pre>
          <code>{source}</code>
        </pre>
      </>
    );
  }
  return (
    <img
      src={image}
      alt="Mermaid diagram"
      className="mx-auto block h-auto max-w-full rounded-md bg-white"
      onError={() => setImage(null)}
    />
  );
}
