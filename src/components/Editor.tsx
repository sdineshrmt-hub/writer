import { useCallback, useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold,
  Code,
  Eraser,
  Heading3,
  Heading4,
  Italic,
  Link2,
  Link2Off,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';

export interface EditorUpdate {
  html: string;
  json: unknown;
  text: string;
}

interface ToolbarButtonProps {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

function ToolbarButton({ label, active = false, disabled = false, onClick, children }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      className={`tool-btn ${active ? 'tool-btn--active' : ''}`}
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      // Keep the editor selection while clicking toolbar buttons.
      onMouseDown={(event) => event.preventDefault()}
    >
      {children}
    </button>
  );
}

export interface EditorProps {
  /** HTML loaded when the editor mounts. Change the React `key` to reload different content. */
  content: string;
  editable?: boolean;
  placeholder?: string;
  onUpdate: (update: EditorUpdate) => void;
  ariaLabel?: string;
}

/**
 * TipTap rich-text editor. The parent controls content replacement by remounting
 * (changing `key`); updates stream out through `onUpdate` without writing back into the editor.
 */
export function Editor({ content, editable = true, placeholder = 'Start writing…', onUpdate, ariaLabel = 'Section content' }: EditorProps) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [3, 4] },
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
        },
      }),
      Placeholder.configure({ placeholder }),
    ],
    content: content || '<p></p>',
    editable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: 'editor-content',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': ariaLabel,
      },
    },
    onUpdate: ({ editor: instance }) => {
      onUpdateRef.current({
        html: instance.getHTML(),
        json: instance.getJSON(),
        text: instance.getText({ blockSeparator: '\n' }),
      });
    },
  });

  // Keep the editable flag in sync when a generation starts/finishes.
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  // Close the link editor if the editor goes read-only.
  useEffect(() => {
    if (!editable) setLinkOpen(false);
  }, [editable]);

  const state = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      if (!instance) {
        return {
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          code: false,
          h3: false,
          h4: false,
          paragraph: true,
          bulletList: false,
          orderedList: false,
          blockquote: false,
          link: false,
          linkHref: '',
          canUndo: false,
          canRedo: false,
        };
      }
      return {
        bold: instance.isActive('bold'),
        italic: instance.isActive('italic'),
        underline: instance.isActive('underline'),
        strike: instance.isActive('strike'),
        code: instance.isActive('code'),
        h3: instance.isActive('heading', { level: 3 }),
        h4: instance.isActive('heading', { level: 4 }),
        paragraph: instance.isActive('paragraph'),
        bulletList: instance.isActive('bulletList'),
        orderedList: instance.isActive('orderedList'),
        blockquote: instance.isActive('blockquote'),
        link: instance.isActive('link'),
        linkHref: (instance.getAttributes('link').href as string | undefined) ?? '',
        canUndo: instance.can().undo(),
        canRedo: instance.can().redo(),
      };
    },
  });

  const openLinkForm = useCallback(() => {
    if (!editor) return;
    setLinkUrl(state?.linkHref ?? '');
    setLinkOpen(true);
  }, [editor, state?.linkHref]);

  const applyLink = useCallback(() => {
    if (!editor) return;
    const raw = linkUrl.trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkOpen(false);
      return;
    }
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      return;
    }
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return;
    const selectionEmpty = editor.state.selection.empty;
    if (selectionEmpty) {
      editor
        .chain()
        .focus()
        .insertContent({ type: 'text', text: raw.replace(/^mailto:/i, ''), marks: [{ type: 'link', attrs: { href: parsed.href } }] })
        .run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: parsed.href }).run();
    }
    setLinkOpen(false);
    setLinkUrl('');
  }, [editor, linkUrl]);

  if (!editor) {
    return <div className="editor editor--loading" aria-hidden="true" />;
  }

  const chain = () => editor.chain().focus();

  return (
    <div className={`editor ${editable ? '' : 'editor--readonly'}`}>
      <div className="editor-toolbar" role="toolbar" aria-label="Formatting">
        <div className="editor-toolbar__group">
          <ToolbarButton label="Undo" onClick={() => chain().undo().run()} disabled={!editable || !state?.canUndo}>
            <Undo2 size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Redo" onClick={() => chain().redo().run()} disabled={!editable || !state?.canRedo}>
            <Redo2 size={17} aria-hidden="true" />
          </ToolbarButton>
        </div>
        <div className="editor-toolbar__group">
          <ToolbarButton label="Paragraph" active={Boolean(state?.paragraph)} onClick={() => chain().setParagraph().run()} disabled={!editable}>
            <Pilcrow size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Heading 3" active={Boolean(state?.h3)} onClick={() => chain().toggleHeading({ level: 3 }).run()} disabled={!editable}>
            <Heading3 size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Heading 4" active={Boolean(state?.h4)} onClick={() => chain().toggleHeading({ level: 4 }).run()} disabled={!editable}>
            <Heading4 size={17} aria-hidden="true" />
          </ToolbarButton>
        </div>
        <div className="editor-toolbar__group">
          <ToolbarButton label="Bold" active={Boolean(state?.bold)} onClick={() => chain().toggleBold().run()} disabled={!editable}>
            <Bold size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Italic" active={Boolean(state?.italic)} onClick={() => chain().toggleItalic().run()} disabled={!editable}>
            <Italic size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Underline" active={Boolean(state?.underline)} onClick={() => chain().toggleUnderline().run()} disabled={!editable}>
            <UnderlineIcon size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Strikethrough" active={Boolean(state?.strike)} onClick={() => chain().toggleStrike().run()} disabled={!editable}>
            <Strikethrough size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Inline code" active={Boolean(state?.code)} onClick={() => chain().toggleCode().run()} disabled={!editable}>
            <Code size={17} aria-hidden="true" />
          </ToolbarButton>
        </div>
        <div className="editor-toolbar__group">
          <ToolbarButton label="Bulleted list" active={Boolean(state?.bulletList)} onClick={() => chain().toggleBulletList().run()} disabled={!editable}>
            <List size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Numbered list" active={Boolean(state?.orderedList)} onClick={() => chain().toggleOrderedList().run()} disabled={!editable}>
            <ListOrdered size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Blockquote" active={Boolean(state?.blockquote)} onClick={() => chain().toggleBlockquote().run()} disabled={!editable}>
            <Quote size={17} aria-hidden="true" />
          </ToolbarButton>
        </div>
        <div className="editor-toolbar__group">
          <ToolbarButton label="Add or edit link" active={Boolean(state?.link) || linkOpen} onClick={openLinkForm} disabled={!editable}>
            <Link2 size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Remove link"
            onClick={() => chain().extendMarkRange('link').unsetLink().run()}
            disabled={!editable || !state?.link}
          >
            <Link2Off size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton label="Horizontal rule" onClick={() => chain().setHorizontalRule().run()} disabled={!editable}>
            <Minus size={17} aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            label="Clear formatting"
            onClick={() => chain().unsetAllMarks().clearNodes().run()}
            disabled={!editable}
          >
            <Eraser size={17} aria-hidden="true" />
          </ToolbarButton>
        </div>
      </div>

      {linkOpen && editable ? (
        <form
          className="editor-linkbar"
          onSubmit={(event) => {
            event.preventDefault();
            applyLink();
          }}
        >
          <label htmlFor="editor-link-url" className="editor-linkbar__label">
            Link URL
          </label>
          <input
            id="editor-link-url"
            className="input input--sm"
            value={linkUrl}
            onChange={(event) => setLinkUrl(event.target.value)}
            placeholder="https://example.com/page"
            inputMode="url"
            autoComplete="off"
            data-autofocus
            autoFocus
          />
          <button type="submit" className="btn btn--primary btn--sm" disabled={!linkUrl.trim()}>
            Apply link
          </button>
          {state?.link ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => {
                chain().extendMarkRange('link').unsetLink().run();
                setLinkOpen(false);
              }}
            >
              Remove
            </button>
          ) : null}
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setLinkOpen(false)}>
            Cancel
          </button>
        </form>
      ) : null}

      <EditorContent editor={editor} className="editor-surface" />
    </div>
  );
}
