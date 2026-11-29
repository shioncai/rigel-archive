// How two songs that are not the same piece relate (song_links, migration 0019): the words for each end of a
// relation, for the admin's song page and the public one. Pure, so both can import it.

import { N_ } from './i18n';
import type { SongLinkKind } from './songs';

/** A relation read from one song: `out` is the song that is based on, part of or a medley of the other. */
export const RELATION_LABELS: Record<SongLinkKind, { out: string; in: string }> = {
  based_on: { out: N_('改编自'), in: N_('改编为') },
  part_of: { out: N_('出自'), in: N_('包含') },
  medley: { out: N_('串烧收录'), in: N_('收录于串烧') },
  related: { out: N_('相关'), in: N_('相关') },
  distinct: { out: N_('同名的另一首'), in: N_('同名的另一首') },
};

/** The order relations are listed in. */
export const RELATION_ORDER: readonly SongLinkKind[] = ['based_on', 'part_of', 'medley', 'related', 'distinct'];

/** The admin's choices when linking: «kind:out» makes this song the link's song_id. */
export const RELATION_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'based_on:out', label: N_('这首改编自所选乐曲') },
  { value: 'based_on:in', label: N_('所选乐曲改编自这首') },
  { value: 'part_of:out', label: N_('这首是所选乐曲的一部分（乐章、片段）') },
  { value: 'part_of:in', label: N_('所选乐曲是这首的一部分（乐章、片段）') },
  { value: 'medley:out', label: N_('这首是串烧（XFD），收录了所选乐曲') },
  { value: 'medley:in', label: N_('所选乐曲是串烧（XFD），收录了这首') },
  { value: 'related', label: N_('相关（在说明里写明怎样相关）') },
  { value: 'distinct', label: N_('同名但不是同一首（只在后台显示）') },
];
