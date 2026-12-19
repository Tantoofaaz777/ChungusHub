// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
import type { DndEvent } from 'svelte-dnd-action';

declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

// The events a drag zone fires. `use:` declared these on its element through the action's
// type; an attachment declares nothing, so they are listed here.
declare module 'svelte/elements' {
	export interface HTMLAttributes<T> {
		onconsider?: (event: CustomEvent<DndEvent<any>> & { currentTarget: EventTarget & T }) => void;
		onfinalize?: (event: CustomEvent<DndEvent<any>> & { currentTarget: EventTarget & T }) => void;
	}
}

export {};
