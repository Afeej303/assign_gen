import mammoth from 'mammoth';
import type { BlockType, DocumentLine, TextDirection, TextRun } from '../types/handwriting';

const ARABIC_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_GLOBAL_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_GLOBAL_REGEX = /[A-Za-z]/g;

export function detectTextDirection(text: string): TextDirection {
  if (!ARABIC_REGEX.test(text)) {
    return 'ltr';
  }
  const arabicMatches = text.match(ARABIC_GLOBAL_REGEX)?.length ?? 0;
  const latinMatches = text.match(LATIN_GLOBAL_REGEX)?.length ?? 0;
  // Treat line as RTL if Arabic characters exist and are at least as prominent as Latin,
  // or if the first strong directional letter is Arabic.
  const firstStrong = text.match(/[A-Za-z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/);
  if (firstStrong && ARABIC_REGEX.test(firstStrong[0])) {
    return 'rtl';
  }
  return arabicMatches >= latinMatches ? 'rtl' : 'ltr';
}

export function containsArabic(text: string): boolean {
  return ARABIC_REGEX.test(text);
}

/**
 * Parse inline markdown formatting into styled runs:
 * Supports ***bold italic***, **bold**, *italic*, __underline__, and <u>underline</u>, <b>, <i>.
 */
export function parseInlineMarkdown(input: string): TextRun[] {
  if (!input) return [];

  const runs: TextRun[] = [];
  let i = 0;

  // Tokenize via recursive/priority regex matching
  const tokenRegex =
    /(\*\*\*([\s\S]+?)\*\*\*|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^\s*][\s\S]*?[^\s*]|[^\s*])\*|<u>([\s\S]+?)<\/u>|<b>([\s\S]+?)<\/b>|<i>([\s\S]+?)<\/i>)/g;

  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(input)) !== null) {
    if (match.index > i) {
      runs.push({
        text: input.slice(i, match.index),
        bold: false,
        italic: false,
        underline: false,
      });
    }

    if (match[2] !== undefined) {
      runs.push({ text: match[2], bold: true, italic: true, underline: false });
    } else if (match[3] !== undefined) {
      // Check if underline nested inside bold
      const inner = match[3];
      const sub = parseInlineMarkdown(inner);
      for (const s of sub) {
        runs.push({ ...s, bold: true });
      }
    } else if (match[4] !== undefined) {
      const inner = match[4];
      const sub = parseInlineMarkdown(inner);
      for (const s of sub) {
        runs.push({ ...s, underline: true });
      }
    } else if (match[5] !== undefined) {
      runs.push({ text: match[5], bold: false, italic: true, underline: false });
    } else if (match[6] !== undefined) {
      const sub = parseInlineMarkdown(match[6]);
      for (const s of sub) {
        runs.push({ ...s, underline: true });
      }
    } else if (match[7] !== undefined) {
      const sub = parseInlineMarkdown(match[7]);
      for (const s of sub) {
        runs.push({ ...s, bold: true });
      }
    } else if (match[8] !== undefined) {
      const sub = parseInlineMarkdown(match[8]);
      for (const s of sub) {
        runs.push({ ...s, italic: true });
      }
    }

    i = match.index + match[0].length;
  }

  if (i < input.length) {
    runs.push({
      text: input.slice(i),
      bold: false,
      italic: false,
      underline: false,
    });
  }

  return mergeAdjacentRuns(runs);
}

function mergeAdjacentRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      prev.underline === run.underline
    ) {
      prev.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

export function parseMarkdownToLines(markdown: string): DocumentLine[] {
  const rawLines = markdown.replace(/\r\n/g, '\n').split('\n');

  return rawLines.map((rawLine, index) => {
    let working = rawLine;
    let inlineFontScale: number | undefined;

    // Leading [fs:X] before block marker (e.g., "[fs:1.5] # Heading" or "[fs:1.2] Text")
    const leadingFs = working.match(/^\s*\[fs:(\d+(?:\.\d+)?)\]\s*/i);
    if (leadingFs) {
      const val = parseFloat(leadingFs[1]);
      if (!Number.isNaN(val) && val > 0) {
        inlineFontScale = Math.min(4, Math.max(0.4, val));
      }
      working = working.slice(leadingFs[0].length);
    }

    const trimmed = working.trim();
    if (!trimmed) {
      return {
        index,
        blockType: 'blank',
        direction: 'ltr',
        inlineFontScale,
        runs: [],
        plainText: '',
        rawLine,
      };
    }

    let blockType: BlockType = 'paragraph';
    let content = working;

    const headingMatch = working.match(/^\s*(#{1,6})\s+(.*)$/);
    const bulletMatch = working.match(/^\s*(?:[-*+•])\s+(.*)$/);

    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blockType = `h${level}` as BlockType;
      content = headingMatch[2];
    } else if (bulletMatch) {
      blockType = 'bullet';
      content = bulletMatch[1];
    }

    // Also allow [fs:X] immediately after heading or bullet marker (e.g., "# [fs:1.4] Title")
    if (inlineFontScale === undefined) {
      const afterMarkerFs = content.match(/^\s*\[fs:(\d+(?:\.\d+)?)\]\s*/i);
      if (afterMarkerFs) {
        const val = parseFloat(afterMarkerFs[1]);
        if (!Number.isNaN(val) && val > 0) {
          inlineFontScale = Math.min(4, Math.max(0.4, val));
        }
        content = content.slice(afterMarkerFs[0].length);
      }
    }

    const runs = parseInlineMarkdown(content.trimEnd());
    const plainText = runs.map((r) => r.text).join('');
    const direction = detectTextDirection(plainText);

    return {
      index,
      blockType,
      direction,
      inlineFontScale,
      runs,
      plainText,
      rawLine,
    };
  });
}

function serializeRunsToMarkdown(runs: TextRun[]): string {
  return runs
    .map((run) => {
      let text = run.text;
      if (!text) return '';
      if (run.underline) text = `__${text}__`;
      if (run.bold && run.italic) {
        text = `***${text}***`;
      } else if (run.bold) {
        text = `**${text}**`;
      } else if (run.italic) {
        text = `*${text}*`;
      }
      return text;
    })
    .join('');
}

export function linesToMarkdown(lines: DocumentLine[]): string {
  return lines
    .map((line) => {
      if (line.blockType === 'blank') return '';
      const fsPrefix = line.inlineFontScale ? `[fs:${line.inlineFontScale}] ` : '';
      const body = serializeRunsToMarkdown(line.runs);
      if (line.blockType.startsWith('h')) {
        const level = parseInt(line.blockType.slice(1), 10);
        return `${fsPrefix}${'#'.repeat(level)} ${body}`;
      }
      if (line.blockType === 'bullet') {
        return `${fsPrefix}- ${body}`;
      }
      return `${fsPrefix}${body}`;
    })
    .join('\n');
}

interface ActiveStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

function collectRunsFromElement(node: Node, style: ActiveStyle, out: TextRun[]) {
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = node.textContent ?? '';
    const normalized = raw.replace(/\u00A0/g, ' ');
    if (normalized) {
      out.push({
        text: normalized,
        bold: style.bold,
        italic: style.italic,
        underline: style.underline,
      });
    }
    return;
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'title') {
    return;
  }

  if (tag === 'br') {
    out.push({ text: '\n', bold: false, italic: false, underline: false });
    return;
  }

  const inlineStyle = el.getAttribute('style') ?? '';
  const hasBoldStyle =
    /font-weight\s*:\s*(bold|[6-9]00)/i.test(inlineStyle) || tag === 'strong' || tag === 'b';
  const hasItalicStyle =
    /font-style\s*:\s*italic/i.test(inlineStyle) || tag === 'em' || tag === 'i';
  const hasUnderlineStyle =
    /text-decoration(?:-line)?\s*:[^;]*underline/i.test(inlineStyle) || tag === 'u';

  const nextStyle: ActiveStyle = {
    bold: style.bold || hasBoldStyle,
    italic: style.italic || hasItalicStyle,
    underline: style.underline || hasUnderlineStyle,
  };

  for (const child of Array.from(el.childNodes)) {
    collectRunsFromElement(child, nextStyle, out);
  }
}

function splitRunsByNewline(runs: TextRun[]): TextRun[][] {
  const result: TextRun[][] = [[]];
  for (const run of runs) {
    if (!run.text.includes('\n')) {
      result[result.length - 1].push(run);
      continue;
    }
    const parts = run.text.split('\n');
    parts.forEach((part, idx) => {
      if (part) {
        result[result.length - 1].push({ ...run, text: part });
      }
      if (idx < parts.length - 1) {
        result.push([]);
      }
    });
  }
  return result;
}

/**
 * Converts HTML from Mammoth.js (.docx) or rich-text paste (Word / Google Docs)
 * into clean DocumentLine[] preserving H1-H6, bullets, bold, italic, and underline.
 */
export function parseHtmlToLines(html: string): DocumentLine[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const lines: DocumentLine[] = [];

  const pushBlock = (blockType: BlockType, runs: TextRun[]) => {
    const segments = splitRunsByNewline(runs);
    for (const seg of segments) {
      const merged = mergeAdjacentRuns(seg);
      const plainText = merged.map((r) => r.text).join('').trim();
      if (!plainText) {
        // Avoid piling consecutive empty lines unnecessarily
        if (lines.length > 0 && lines[lines.length - 1].blockType !== 'blank') {
          lines.push({
            index: lines.length,
            blockType: 'blank',
            direction: 'ltr',
            runs: [],
            plainText: '',
            rawLine: '',
          });
        }
        continue;
      }
      lines.push({
        index: lines.length,
        blockType,
        direction: detectTextDirection(plainText),
        runs: merged,
        plainText,
        rawLine: plainText,
      });
    }
  };

  const walkBlockNodes = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = (child.textContent ?? '').trim();
        if (text) {
          pushBlock('paragraph', [{ text, bold: false, italic: false, underline: false }]);
        }
        continue;
      }

      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();

      if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'head') {
        continue;
      }

      if (/^h[1-6]$/.test(tag)) {
        const runs: TextRun[] = [];
        collectRunsFromElement(el, { bold: false, italic: false, underline: false }, runs);
        pushBlock(tag as BlockType, runs);
      } else if (tag === 'ul' || tag === 'ol') {
        walkBlockNodes(el);
      } else if (tag === 'li') {
        // Extract direct inline content of li, while also handling nested lists
        const nestedLists: HTMLElement[] = [];
        const runs: TextRun[] = [];
        for (const liChild of Array.from(el.childNodes)) {
          if (
            liChild.nodeType === Node.ELEMENT_NODE &&
            ['ul', 'ol'].includes((liChild as HTMLElement).tagName.toLowerCase())
          ) {
            nestedLists.push(liChild as HTMLElement);
          } else {
            collectRunsFromElement(liChild, { bold: false, italic: false, underline: false }, runs);
          }
        }
        pushBlock('bullet', runs);
        for (const nl of nestedLists) {
          walkBlockNodes(nl);
        }
      } else if (tag === 'p' || tag === 'blockquote' || tag === 'pre') {
        const runs: TextRun[] = [];
        collectRunsFromElement(el, { bold: false, italic: false, underline: false }, runs);
        pushBlock('paragraph', runs);
      } else if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'main') {
        // Check if container holds child block elements
        const hasChildBlocks = Array.from(el.children).some((c) =>
          ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table'].includes(
            c.tagName.toLowerCase()
          )
        );
        if (hasChildBlocks) {
          walkBlockNodes(el);
        } else {
          const runs: TextRun[] = [];
          collectRunsFromElement(el, { bold: false, italic: false, underline: false }, runs);
          pushBlock('paragraph', runs);
        }
      } else if (tag === 'table' || tag === 'tbody' || tag === 'thead') {
        walkBlockNodes(el);
      } else if (tag === 'tr') {
        const cells = Array.from(el.querySelectorAll('td, th'))
          .map((cell) => (cell.textContent ?? '').trim())
          .filter(Boolean);
        if (cells.length) {
          pushBlock('paragraph', [
            { text: cells.join('   —   '), bold: false, italic: false, underline: false },
          ]);
        }
      } else {
        const runs: TextRun[] = [];
        collectRunsFromElement(el, { bold: false, italic: false, underline: false }, runs);
        if (runs.length > 0) {
          pushBlock('paragraph', runs);
        }
      }
    }
  };

  walkBlockNodes(doc.body);

  // Trim trailing blank line
  while (lines.length > 0 && lines[lines.length - 1].blockType === 'blank') {
    lines.pop();
  }

  return lines.map((line, i) => ({ ...line, index: i }));
}

export async function parseDocxFile(
  file: File
): Promise<{ lines: DocumentLine[]; markdown: string; warnings: string[] }> {
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.convertToHtml({ arrayBuffer });
  const lines = parseHtmlToLines(result.value);
  const markdown = linesToMarkdown(lines);
  const warnings = result.messages
    .filter((m) => m.type === 'warning')
    .map((m) => m.message);
  return { lines, markdown, warnings };
}
