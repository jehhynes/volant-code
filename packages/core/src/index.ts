// The plugin contract, which a plugin in another repository imports from this entry, with the source contract, the model and the icon,
// settings field and done reason types it names.
export * from '@volant/domain/contract/plugin';
export * from '@volant/domain/contract/source';
export * from '@volant/domain/model';
export type { SourceIcon, ThemeColor } from '@volant/shared/routes/listHeaderRoutes';
export type { Field } from '@volant/shared/settings/field';
export type { DoneReason } from '@volant/shared/list/marks';
