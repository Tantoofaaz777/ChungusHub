import { dragHandleZone, type Item, type Options } from 'svelte-dnd-action';
import { fromAction } from 'svelte/attachments';

/**
 * `dragHandleZone` as an attachment: `{@attach dragZone(() => ({ items, type, … }))}`.
 *
 * The zone wires up its rows only when its options update. `use:` sent an update when
 * anything inside the options changed, but `fromAction` tracks only what the callback
 * itself reads, so a row added to or moved within the same array would go unnoticed and
 * could not be dragged. Reading the whole object keeps the `use:` behavior.
 */
export function dragZone<T extends Item>(options: () => Options<T>) {
	return fromAction(dragHandleZone<T>, () => readDeep(options()));
}

function readDeep<T>(value: T, seen = new Set<object>()): T {
	if (typeof value === 'object' && value !== null && !seen.has(value)) {
		seen.add(value);
		for (const entry of Object.values(value)) readDeep(entry, seen);
	}
	return value;
}
