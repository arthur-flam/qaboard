// The annotation selected in the viewer, in the address of its page: a link opens the input with it selected. `linked`: what the address names (a
// public id, or an integer one), `onLink(value)`: writes it there ('' for none), without a step in the history; => false when the page didn't.
import { useEffect, useRef } from "react";
import { Intent } from "@blueprintjs/core";

import { url_for_selection } from "../routing/selection";
import { copyLink } from "../utils/clipboard";
import { annotation_label, is_saved_id, is_whole } from "./annotations";
import { names_set, ref_of } from "./annotationsPage/browse";
import { input_name } from "./api";

const nothing = '';

export const useAnnotationLink = ({ linked: asked, onLink, editor, is_waiting }) => {
  const linked = String(asked ?? nothing);
  const { annotation, annotations, focusOn } = editor;
  const selected = annotation && is_saved_id(annotation.id) ? annotation : null;
  const is_known = !editor.isPending && !editor.error && !is_waiting;
  const target = linked && is_known ? annotations.find(a => names_set(linked, a)) : null;

  // -- From the address: selected and in view, once. `written`: what we wrote, that comes back in `linked`
  const written = useRef([]), done = useRef(nothing), told_missing = useRef(nothing);
  useEffect(() => {
    if (done.current === linked) return;
    const ours = written.current.indexOf(linked);
    if (ours >= 0) {
      written.current.splice(0, ours + 1);
      done.current = linked;
      return;
    }
    if (linked && !target) {
      if (!is_known || told_missing.current === linked) return;
      told_missing.current = linked;
      editor.say("The annotation of this link isn't here: it was deleted, or you don't see its set");
      return;
    }
    done.current = linked;
    if (target && target.id !== editor.selected) focusOn(target.id);
  });

  // -- To the address: what people select. Going to another input unselects, and the page writes that address
  const before = useRef(null);
  useEffect(() => {
    const previous = before.current;
    if (previous?.id === selected?.id) return;
    before.current = selected;
    const now = written.current.at(-1) ?? linked;
    // brought there by the address, that may already say another one
    if (editor.brought || !onLink) return;
    if (selected ? names_set(now, selected) : !(previous && now && names_set(now, previous))) return;
    const value = selected ? ref_of(selected) : nothing;
    if (onLink(value) !== false) written.current.push(value);
  });

  // The link to what's selected, or to the input
  const copy = () => {
    const { pathname, search } = url_for_selection(selected ? { annotation: ref_of(selected) } : {}, window.location);
    const url = `${window.location.origin}${pathname}${search ? `?${search}` : ''}`;
    const name = input_name(editor.input), label = selected && annotation_label(selected);
    if (!selected) return copyLink({ url, text: name });
    const group = editor.group_of(selected.group), what = is_whole(selected) ? 'annotation' : 'region';
    const is_personal = group?.visibility === 'personal';
    return copyLink({ url, text: label ? `${label}, on ${name}` : `A ${what} of ${name}` }, {
      what: `the link to the ${what}`,
      ...(is_personal ? {
        message: `Copied the link. Only you see this ${what}: its set is personal.`, icon: 'person', intent: Intent.WARNING, timeout: 10000,
        action: group.can_share ? { text: 'Share the set with the project', onClick: () => editor.share(group, { visibility: 'project' }) } : undefined,
      } : {}),
    });
  };
  return { copy, selected };
};
