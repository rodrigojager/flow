import type { FlowStudioGraph } from '../../api/client';
import { navigate } from '../../app/router';

/**
 * Hand-off of an unsaved draft (an AI proposal or a template) from the Flows home to the editor. The draft sits in
 * sessionStorage under `EDITOR_DRAFT_STORAGE_KEY` and the editor opens at `/editor?draft=1`; the editor reads it once
 * with `takeEditorDraft` and the user reviews it before saving. A saved flow opens at `/editor?path=<workspace path>`.
 */
export const EDITOR_DRAFT_STORAGE_KEY = 'flow-studio-editor-draft';

export interface EditorDraft {
    graph: FlowStudioGraph;
    /** `blank`: an empty flow started by hand; it has nothing to review. */
    origin: 'author' | 'template' | 'blank';
    /** Template id, for `origin: 'template'`. */
    templateId?: string;
    summary?: string;
    assumptions?: string[];
    warnings?: string[];
}

export function openDraftInEditor(draft: EditorDraft): void {
    sessionStorage.setItem(EDITOR_DRAFT_STORAGE_KEY, JSON.stringify(draft));
    navigate('/editor?draft=1');
}

/** Returns the pending draft and clears it, or undefined when there is none. */
export function takeEditorDraft(): EditorDraft | undefined {
    const text = sessionStorage.getItem(EDITOR_DRAFT_STORAGE_KEY);
    sessionStorage.removeItem(EDITOR_DRAFT_STORAGE_KEY);
    if (!text) return undefined;
    try {
        return JSON.parse(text) as EditorDraft;
    } catch {
        return undefined;
    }
}

export function openFlowInEditor(path: string): void {
    navigate(`/editor?path=${encodeURIComponent(path)}`);
}
