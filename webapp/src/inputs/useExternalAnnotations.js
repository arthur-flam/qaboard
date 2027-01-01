// What the site's external sources (backend/annotations.py) know of the input shown in the viewer: read-only, like in run viewers, whose queries
// and choices of what shows these are (regionProviders.js). Their regions' ids here are "ext:<source>:<id>".
import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";

import { useSiteConfig } from "../hooks/server";
import { usePrefsStore } from "../stores/prefs";
import { annotationProvider, isGroupShown } from "../viewers/images/regionProviders";
import { regionsQuery } from "../viewers/images/regionSearch";

export const is_external_id = id => typeof id === 'string' && id.startsWith('ext:');

// The run-like context their providers expect
const input_context = input => ({
  output_new: {
    test_input_database: input?.database,
    test_input_path: input?.path,
    test_input_metadata: input?.metadata ?? {},
    deleted: false,
  },
});

// (the same object until they change)
const results = found => found.map(({ data, error, isPending }) => ({ data, error, isPending }));

const sources_of = (providers, found) => providers.map(({ source, label, group_noun }, i) => {
  const { data, error, isPending } = found[i];
  return {
    source,
    label,
    group_noun,
    groups: data?.groups ?? [],
    regions: (data?.regions ?? []).map(region => ({ ...region, color: region.color ?? data.groups.find(group => group.id === region.group)?.color, id: `ext:${source}:${region.id}` })),
    loading: isPending,
    error,
  };
});
const shown_regions = (sources, choices) => sources.flatMap(({ source, label, groups, regions: all }) => {
  const shown = new Map(groups.filter(group => isGroupShown(group, choices?.[source])).map(group => [group.id, group]));
  return all.filter(region => shown.has(region.group))
    .map(region => ({ ...region, readOnly: true, label: region.label ?? label, layer: { label: shown.get(region.group).label ?? label, owner: label } }));
});

// {sources: [{source, label, group_noun, groups, regions, loading, error}], regions: those the viewer shows, selected: {source, region, group}}
export const useExternalAnnotations = (input, selected) => {
  const { annotation_sources } = useSiteConfig();
  // (by hand, like the two below: the compiler doesn't keep what's read on both sides of a hook, and the viewer draws another array's regions again)
  const [providers, context] = useMemo(() => {
    const context = input_context(input);
    return [(annotation_sources ?? []).map(annotationProvider).filter(provider => !!input && provider.available(context)), context];
  }, [annotation_sources, input]);
  const found = useQueries({ queries: providers.map(provider => ({ ...regionsQuery(provider, context, 'high'), enabled: !!input })), combine: results });
  const choices = usePrefsStore(state => state.annotationGroups);
  const sources = useMemo(() => sources_of(providers, found), [providers, found]);
  const regions = useMemo(() => shown_regions(sources, choices), [sources, choices]);
  const source = is_external_id(selected) ? sources.find(({ regions: all }) => all.some(region => region.id === selected)) : undefined;
  const region = source?.regions.find(({ id }) => id === selected);
  return { sources, regions, selected: source ? { source, region, group: source.groups.find(group => group.id === region.group) ?? null } : null };
};
