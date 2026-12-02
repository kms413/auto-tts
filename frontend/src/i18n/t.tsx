/** Minimal typed translator. Keeps the i18n runtime tiny and dependency-free. */

import { useLocale } from './locale-context'

import type { MessageId } from './messages/zh-CN'

/** Values substituted into `{named}` placeholders. */
export type MessageValues = Record<string, string | number>

/** Signature of the translator returned by `useT`. */
export type Translate = (id: MessageId, values?: MessageValues) => string

/** Returns a translator usable for attributes such as placeholder and aria-label. */
export function useT(): Translate {
  return useLocale().t
}
