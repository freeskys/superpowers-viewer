import mermaid from 'mermaid';

export type MermaidRenderer = (source: string) => Promise<string>;
export type MermaidFrameWindow = Window & { renderMermaid?: MermaidRenderer };

let nextRenderId = 0;

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: false,
  suppressErrorRendering: true,
  theme: 'default',
  secure: [...(mermaid.mermaidAPI.defaultConfig.secure ?? []), 'htmlLabels', 'dompurifyConfig', 'themeCSS'],
});

(window as MermaidFrameWindow).renderMermaid = async (source) => {
  const scratch = document.createElement('div');
  document.body.append(scratch);
  try {
    const { svg } = await mermaid.render('spview-mermaid-' + ++nextRenderId, source, scratch);
    return svg;
  } finally {
    scratch.remove();
  }
};
