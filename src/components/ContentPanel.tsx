import React, { useRef, useState } from 'react';
import {
  Bold,
  FileText,
  FileUp,
  Heading1,
  Heading2,
  Italic,
  List,
  RotateCcw,
  Trash2,
  Type,
  Underline,
} from 'lucide-react';
import { DEFAULT_MARKDOWN } from '../constants/fontsAndPresets';
import type { InputMode } from '../types/handwriting';
import { linesToMarkdown, parseDocxFile, parseHtmlToLines } from '../utils/documentParser';

interface ContentPanelProps {
  markdown: string;
  onChangeMarkdown: (next: string) => void;
  inputMode: InputMode;
  onChangeInputMode: (mode: InputMode) => void;
  wordCount: number;
  lineCount: number;
  onNotify: (message: string) => void;
}

export function ContentPanel({
  markdown,
  onChangeMarkdown,
  inputMode,
  onChangeInputMode,
  wordCount,
  lineCount,
  onNotify,
}: ContentPanelProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const richPasteRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isParsingDocx, setIsParsingDocx] = useState(false);
  const [lastDocxInfo, setLastDocxInfo] = useState<{
    fileName: string;
    lineCount: number;
  } | null>(null);

  const insertFormat = (prefix: string, suffix = '', placeholder = 'text') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = markdown.slice(start, end) || placeholder;
    const next =
      markdown.slice(0, start) + prefix + selected + suffix + markdown.slice(end);
    onChangeMarkdown(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + prefix.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
    });
  };

  const insertLinePrefix = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const lineStart = markdown.lastIndexOf('\n', start - 1) + 1;
    const next =
      markdown.slice(0, lineStart) + prefix + markdown.slice(lineStart);
    onChangeMarkdown(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    });
  };

  const handleRichPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const html = e.clipboardData.getData('text/html');
    const plain = e.clipboardData.getData('text/plain');
    if (html) {
      e.preventDefault();
      const parsed = parseHtmlToLines(html);
      const md = linesToMarkdown(parsed);
      onChangeMarkdown(md);
      if (richPasteRef.current) {
        richPasteRef.current.innerHTML = '';
        // Display clean safe plain preview of extracted lines inside paste box
        parsed.forEach((line) => {
          const block = document.createElement(
            line.blockType.startsWith('h') ? line.blockType : 'p'
          );
          block.dir = line.direction;
          block.textContent =
            line.blockType === 'bullet' ? `• ${line.plainText}` : line.plainText || '\u00A0';
          richPasteRef.current?.appendChild(block);
        });
      }
      onNotify(`Converted rich paste (${parsed.length} lines preserved)`);
    } else if (plain) {
      e.preventDefault();
      onChangeMarkdown(plain);
      if (richPasteRef.current) {
        richPasteRef.current.textContent = plain;
      }
      onNotify('Pasted plain text into document');
    }
  };

  const handleRichInput = () => {
    if (!richPasteRef.current) return;
    const html = richPasteRef.current.innerHTML;
    const parsed = parseHtmlToLines(html);
    onChangeMarkdown(linesToMarkdown(parsed));
  };

  const processDocxFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.docx')) {
      onNotify('Please select a valid .docx Word document.');
      return;
    }
    setIsParsingDocx(true);
    try {
      const { lines, markdown: extractedMd } = await parseDocxFile(file);
      onChangeMarkdown(extractedMd);
      setLastDocxInfo({ fileName: file.name, lineCount: lines.length });
      onNotify(`Imported ${file.name} (${lines.length} lines)`);
    } catch {
      onNotify('Could not read that .docx file. Make sure it is a valid Word document.');
    } finally {
      setIsParsingDocx(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void processDocxFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processDocxFile(file);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Input Mode Segmented Switcher */}
      <div className="px-4 pt-4 pb-3 border-b border-[#E4E6EB]">
        <div className="grid grid-cols-3 gap-1 p-1 bg-[#F3F4F6] rounded-lg">
          {(
            [
              { id: 'markdown', label: 'Markdown' },
              { id: 'rich-paste', label: 'Rich Paste' },
              { id: 'docx', label: 'DOCX File' },
            ] as const
          ).map((mode) => {
            const active = inputMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => onChangeInputMode(mode.id)}
                className={`py-2 px-2 text-xs font-medium rounded-md transition-all whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-white text-[#111827] shadow-xs'
                    : 'text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                {mode.label}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-center justify-between text-xs text-[#6B7280] font-mono tabular-nums">
          <span>
            {wordCount} words · {lineCount} lines
          </span>
          <div className="flex items-center gap-3 font-sans">
            <button
              type="button"
              onClick={() => {
                onChangeMarkdown(DEFAULT_MARKDOWN);
                onNotify('Loaded bilingual sample document');
              }}
              className="inline-flex items-center gap-1 text-xs text-[#4B5563] hover:text-[#1E3A8A] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Sample</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onChangeMarkdown('');
                if (richPasteRef.current) richPasteRef.current.innerHTML = '';
              }}
              className="inline-flex items-center gap-1 text-xs text-[#4B5563] hover:text-[#DC2626] transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </div>
      </div>

      {/* Mode 1: Markdown Editor */}
      {inputMode === 'markdown' && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Quick Formatting Toolbar */}
          <div className="px-4 py-2 border-b border-[#E4E6EB] bg-[#FAFAFB] flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={() => insertLinePrefix('# ')}
              title="Heading 1"
              className="p-1.5 rounded hover:bg-[#E5E7EB]/70 text-[#374151] transition-colors cursor-pointer"
            >
              <Heading1 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix('## ')}
              title="Heading 2"
              className="p-1.5 rounded hover:bg-[#E5E7EB]/70 text-[#374151] transition-colors cursor-pointer"
            >
              <Heading2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix('- ')}
              title="Bullet item"
              className="p-1.5 rounded hover:bg-[#E5E7EB]/70 text-[#374151] transition-colors cursor-pointer"
            >
              <List className="w-4 h-4" />
            </button>
            <span className="w-px h-4 bg-[#E4E6EB] mx-1" aria-hidden="true" />
            <button
              type="button"
              onClick={() => insertFormat('**', '**', 'bold text')}
              title="Bold (**text**)"
              className="p-1.5 rounded hover:bg-[#E5E7EB]/70 text-[#374151] transition-colors cursor-pointer"
            >
              <Bold className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => insertFormat('*', '*', 'italic text')}
              title="Italic (*text*)"
              className="p-1.5 rounded hover:bg-[#E5E7EB]/70 text-[#374151] transition-colors cursor-pointer"
            >
              <Italic className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => insertFormat('__', '__', 'underlined')}
              title="Underline (__text__)"
              className="p-1.5 rounded hover:bg-[#E5E7EB]/70 text-[#374151] transition-colors cursor-pointer"
            >
              <Underline className="w-4 h-4" />
            </button>
            <span className="w-px h-4 bg-[#E4E6EB] mx-1" aria-hidden="true" />
            <button
              type="button"
              onClick={() => insertLinePrefix('[fs:1.35] ')}
              title="Insert inline font-size override [fs:1.35]"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-mono text-[#1E3A8A] hover:bg-[#1E3A8A]/8 rounded transition-colors cursor-pointer"
            >
              <Type className="w-3.5 h-3.5" />
              <span>[fs:1.35]</span>
            </button>
          </div>

          <textarea
            ref={textareaRef}
            value={markdown}
            onChange={(e) => onChangeMarkdown(e.target.value)}
            dir="auto"
            spellCheck={false}
            placeholder="Type or paste Markdown here… Supports # Headings, - Bullets, **bold**, *italic*, __underline__, Arabic RTL lines, and leading [fs:1.5] tags."
            className="flex-1 w-full p-4 text-sm leading-relaxed text-[#111827] bg-white resize-none focus:outline-none studio-scroll font-sans"
          />

          <div className="px-4 py-2.5 border-t border-[#E4E6EB] bg-[#FAFAFB] text-[12px] text-[#6B7280] leading-snug">
            Prefix any line with <code className="font-mono text-[#1E3A8A]">[fs:1.5]</code> to override its font scale. Arabic script automatically switches to right-to-left margin alignment.
          </div>
        </div>
      )}

      {/* Mode 2: Rich Text Copy-Paste */}
      {inputMode === 'rich-paste' && (
        <div className="flex-1 flex flex-col p-4 gap-3 min-h-0">
          <div className="text-xs text-[#4B5563] leading-relaxed">
            Copy formatted text directly from Microsoft Word, Google Docs, or web articles and paste below. Headings (H1–H6), bullet lists, bold, italic, and underlined text are automatically preserved.
          </div>

          <div
            ref={richPasteRef}
            contentEditable
            suppressContentEditableWarning
            onPaste={handleRichPaste}
            onInput={handleRichInput}
            data-placeholder="Press Ctrl+V / Cmd+V here to paste formatted text from Word or Google Docs…"
            className="rich-paste-area flex-1 min-h-[240px] p-4 rounded-lg border border-[#D1D5DB] focus:border-[#1E3A8A] focus:outline-none bg-white text-sm text-[#111827] leading-relaxed overflow-y-auto studio-scroll"
          />

          <div className="flex items-center justify-between text-xs text-[#6B7280]">
            <span>Automatically syncs with the Markdown &amp; Line editors.</span>
            <button
              type="button"
              onClick={() => onChangeInputMode('markdown')}
              className="text-[#1E3A8A] font-medium hover:underline cursor-pointer"
            >
              View extracted Markdown
            </button>
          </div>
        </div>
      )}

      {/* Mode 3: DOCX Upload */}
      {inputMode === 'docx' && (
        <div className="flex-1 flex flex-col p-4 gap-4 overflow-y-auto studio-scroll">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`flex flex-col items-center justify-center text-center p-8 rounded-xl border border-dashed transition-colors cursor-pointer ${
              isDragging
                ? 'border-[#1E3A8A] bg-[#1E3A8A]/5'
                : 'border-[#CBD5E1] bg-[#FAFAFB] hover:border-[#1E3A8A]/60 hover:bg-[#F8FAFC]'
            }`}
          >
            <FileUp className="w-8 h-8 text-[#1E3A8A] mb-3" />
            <p className="text-sm font-semibold text-[#111827]">
              {isParsingDocx ? 'Extracting Word document…' : 'Drop a .docx file or click to browse'}
            </p>
            <p className="mt-1 text-xs text-[#6B7280] max-w-[260px]">
              Processed locally in your browser with Mammoth.js. Preserves headings, bullets, bold, italic, underline, and Arabic text.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>

          {lastDocxInfo && (
            <div className="p-3.5 rounded-lg border border-[#E4E6EB] bg-white flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <FileText className="w-5 h-5 text-[#1E3A8A] shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#111827] truncate">
                    {lastDocxInfo.fileName}
                  </p>
                  <p className="text-xs text-[#6B7280] font-mono tabular-nums">
                    {lastDocxInfo.lineCount} lines extracted
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onChangeInputMode('markdown')}
                className="text-xs font-medium text-[#1E3A8A] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Edit text
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
