/**
 * Compatibility entry point for the i18n context.
 *
 * The provider and hook live in `./i18n`; re-exporting them from here keeps
 * older imports (`from './I18nContext'`) working without creating a second,
 * disconnected React context.
 */
export { I18nProvider, useI18n, I18nContext } from './i18n';
export type { Locale, TranslationKey } from './i18n';
