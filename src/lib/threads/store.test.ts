import { afterAll, beforeEach, describe, test, expect, mock } from 'bun:test';
import { emptyAo3Information } from '#shared/threads/ao3.ts';
import type { SaveThreadsRound, ThreadsData, ThreadsRound, ThreadsFeed } from '#shared/threads/types.ts';
import { DEFAULT_THREADS_CONFIG, DEFAULT_THREADS_INSTRUCTIONS } from '#shared/threads/model.ts';
import type { CallTarget } from '#lib/types/llm.ts';
const identity = <T>(value:T)=>value;
(globalThis as any).$state = Object.assign(identity,{raw:identity,snapshot:structuredClone});
(globalThis as any).$derived = Object.assign(identity,{by:(fn:()=>unknown)=>fn()});
const realDb={...await import('#lib/services/database.ts')};
const realChat={...await import('#lib/stores/chat.svelte.ts')};
const realLlm={...await import('#lib/services/llm/provider.ts')};
const realTokenizer={...await import('#lib/tokenizer/index.ts')};
const { THREADS_SUMMARY_POINT } = await import('#lib/stores/connections.svelte.ts');
afterAll(()=>{
	mock.module('#lib/services/database.ts',()=>realDb);mock.module('#lib/stores/chat.svelte.ts',()=>realChat);
	mock.module('#lib/services/llm/provider.ts',()=>realLlm);mock.module('#lib/tokenizer/index.ts',()=>realTokenizer);
});
let reads: {chatId:string; resolve:(data:ThreadsData)=>void; reject:(error:Error)=>void}[]=[];
let calls: {target:CallTarget; source:string; messages:{content:string}[]; signal:AbortSignal; onToken:(text:string)=>void; onThinkingToken:(text:string)=>void; resolve:(result:{content:string;thinking?:string})=>void}[]=[];
let saved:SaveThreadsRound[]=[], failSave=false;
let savedSummaries: { id: string; summary: string }[] = [];
let resetGate: Promise<void> | null = null;
let resets: {chatId:string; expected:{id:string;revision:number}[]}[]=[];
let notesGate: Promise<void> | null = null;
let notesWrites: { chatId: string; notes?: string }[] = [];
let notesGates: Promise<void>[] = [];
let tokenCalls: { text:string; model:string }[]=[];
let summaryModel = 'test', summaryBudget = 100_000;
const path=Array.from({length:5},(_,i)=>({id:String(i+1),parentId:i ? String(i) : null,role:'assistant',content:`Turn ${i+1}`,excludedFromPrompt:i===1}));
const fakeChat:any={activeChat:{id:'a'},currentChatState:{chat:{id:'a'},activePath:path,allMessages:path}};
const empty=():ThreadsData=>({rounds:[],notes:'',ao3:emptyAo3Information(),promptId:null});
const feed:ThreadsFeed={title:'Discussion',post:{username:'op',body:'A question',score:1},comments:[{username:'reader',body:'A theory',score:2,replies:[{username:'other',body:'Agreed',score:1,replies:[]}]}]};
mock.module('#lib/services/database.ts',()=>({...realDb,db:{
	resetThreadsContinuity:async(chatId:string,expected:{id:string;revision:number}[])=>{resets.push({chatId,expected});await resetGate;},
	getThreadsData:(chatId:string)=>new Promise((resolve,reject)=>reads.push({chatId,resolve,reject})),
	updateThreadsNotes:async(chatId: string, patch: { notes?: string })=>{
		notesWrites.push({ chatId, ...patch });
		await (notesGates.shift() ?? notesGate);
	},
	deleteThreadsRound:async()=>{},
	saveThreadsSummary: async (chatId: string, id: string, summary: string) => {
		const round = store.rounds.find(r => r.chatId === chatId && r.id === id)!;
		savedSummaries.push({ id, summary });
		return { ...round, summary, revision: round.revision + 1 };
	},
	addThreadsVersion: async (chatId: string, id: string, revision: number, versionId: string, feed: ThreadsFeed) => {
		const round = store.rounds.find(r => r.chatId === chatId && r.id === id && r.revision === revision)!;
		return { ...round, revision: revision + 1, activeVersionId: versionId,
			versions: [...round.versions, { id: versionId, createdAt: 2, feed }] };
	},
	updateThreadsSummary: async (chatId: string, id: string, expectedSummary: string, summary: string) => {
		const round = store.rounds.find(r => r.chatId === chatId && r.id === id)!;
		if (round.summary !== expectedSummary) throw new Error('The saved summary changed.');
		return { ...round, summary, revision: round.revision + 1 };
	},
	saveThreadsRound:async(input:SaveThreadsRound):Promise<ThreadsRound>=>{saved.push(input);if(failSave)throw new Error('Disconnected');return {...input,revision:1,createdAt:1,activeVersionId:'v1',versions:[{id:'v1',createdAt:1,feed:input.feed}]};}
}}));
mock.module('#lib/stores/chat.svelte.ts',()=>({...realChat,chatStore:fakeChat}));
const isSummaryTarget = (target: CallTarget) => typeof target === 'object' && 'engine' in target && target.engine === THREADS_SUMMARY_POINT;
mock.module('#lib/services/llm/provider.ts',()=>({...realLlm,llmService:{
	modelFor: (target: CallTarget) => isSummaryTarget(target) ? summaryModel : 'test',
	getPromptTokenBudget: (target: CallTarget) => isSummaryTarget(target) ? summaryBudget : 100_000,
	complete: (target: CallTarget, options: any) => new Promise(resolve => calls.push({ target, ...options, resolve }))
}}));
mock.module('#lib/tokenizer/index.ts',()=>({...realTokenizer,countTokens:(text:string,model:string)=>{tokenCalls.push({text,model});return 100;}}));
const {ThreadsStore}=await import('./store.svelte');
const {threadsConfigStore}=await import('./config.svelte');
const {featurePromptsStore}=await import('#lib/stores/featurePrompts.svelte.ts');
const initialFeatureState=structuredClone(featurePromptsStore.state);
let store:InstanceType<typeof ThreadsStore>;
beforeEach(()=>{featurePromptsStore.state=structuredClone(initialFeatureState);reads=[];calls=[];saved=[];savedSummaries=[];resets=[];resetGate=null;failSave=false;notesGate=null;tokenCalls=[];threadsConfigStore.value={...DEFAULT_THREADS_CONFIG};fakeChat.activeChat={id:'a'};fakeChat.currentChatState={chat:{id:'a'},activePath:path,allMessages:path};store=new ThreadsStore();});
beforeEach(() => { summaryModel = 'test'; summaryBudget = 100_000; });
beforeEach(() => { notesWrites = []; notesGates = []; });
async function open() {const p=store.load('a');reads.shift()!.resolve(empty());await p;}
async function start() {store.selected=['5','2'];const p=store.generate();for(let i=0;i<100 && !calls.length;i++) await Promise.resolve();return {p};}
function previous():ThreadsRound {return {id:'previous',chatId:'a',label:'Prior scene',revision:1,createdAt:1,messages:[{...path[0],role:'assistant',index:0,speaker:'Narrator'}],activeVersionId:'v1',versions:[{id:'v1',createdAt:1,feed}]};}
describe('Threads generation lifecycle',()=>{
	test('a saved summary edit survives an older reload and reaches the next feed prompt', async () => {
		await open();
		const round = { ...previous(), summary: 'Original recap' };
		store.rounds = [round];
		store.tab = 'summaries';
		const reload = store.load('a');
		const edited = 'Corrected recap for {{userLower}} and {{charLower}}.{{// {{userLower}}}}';
		await store.updateSummary(round, 'Original recap', edited);
		reads.shift()!.resolve({ ...empty(), rounds: [round] });
		await reload;
		expect(store.tab).toBe('summaries');
		expect(store.rounds[0].summary).toBe(edited);
		expect(calls).toHaveLength(0);
		threadsConfigStore.value = { ...DEFAULT_THREADS_CONFIG, previousRounds: 1, summarizeOlderRounds: true };
		expect(store.promptPreview?.previous[0].summary).toBe('Corrected recap for user and narrator.');
		const { p } = await start();
		expect(calls[0].source).toBe('threads');
		expect(calls[0].messages[0].content).toContain('Corrected recap for user and narrator.');
		expect(calls[0].messages[0].content).not.toContain('Original recap');
		calls[0].resolve({ content: JSON.stringify(feed) });
		await p;
	});

	test('summarizes only the story round leaving the full window and reuses it on the next generation', async () => {
		await open();
		threadsConfigStore.value = { ...DEFAULT_THREADS_CONFIG, summarizeOlderRounds: true, fandomThreads: 0 };
		featurePromptsStore.state.threadsSummaryPrompts = { activeId: 'summary', prompts: [{ id: 'summary', name: 'Recap', content: 'Summarize only {{lastMessage}} for {{userLower}}{{//private summary instruction {{charLower}}}}' }] };
		const makeRound = (index: number) => ({ ...previous(), id: `round-${index + 1}`, label: `Episode ${index + 1}`,
			messages: [{ ...previous().messages[0], ...path[index], role: 'assistant' as const, index }] });
		const archived = { ...previous(), id: 'fork', summary: 'Archived recap', messages: [{ ...previous().messages[0], id: 'outside-branch' }] };
		store.rounds = [makeRound(0), archived, makeRound(1), makeRound(2)];
		store.selected = ['4'];
		const fourth = store.generate();
		for (let i = 0; i < 100 && calls.length < 1; i++) await Promise.resolve();
		expect(calls[0].source).toBe('threads-summary');
		expect(calls[0].messages[0].content).toBe('Summarize only Turn 1 for user\n\n# Story scene\n\n## Episode 1\nTurn 1');
		const firstRecap = '{{charLower}}: First recap';
		calls[0].resolve({ content: firstRecap });
		for (let i = 0; i < 100 && calls.length < 2; i++) await Promise.resolve();
		expect(calls[1].source).toBe('threads');
		expect(calls[1].messages[0].content).toContain('narrator: First recap\n\n## Episode 2\nTurn 2\n\n## Episode 3\nTurn 3\n\n# Recent context\n\n## CURRENT RANGE\nTurn 4');
		expect(calls[1].messages[0].content).not.toContain('Archived recap');
		calls[1].resolve({ content: JSON.stringify(feed) });
		await fourth;
		store.selected = ['5'];
		const fifth = store.generate();
		for (let i = 0; i < 100 && calls.length < 3; i++) await Promise.resolve();
		expect(calls[2].source).toBe('threads-summary');
		expect(calls[2].messages[0].content).toContain('## Episode 2\nTurn 2');
		calls[2].resolve({ content: 'Second recap' });
		for (let i = 0; i < 100 && calls.length < 4; i++) await Promise.resolve();
		expect(calls[3].messages[0].content).toContain('First recap\n\n## Episode 2\nSummary:\nSecond recap\n\n## Episode 3\nTurn 3');
		expect(calls[3].messages[0].content).not.toContain('Turn 2');
		calls[3].resolve({ content: JSON.stringify(feed) });
		await fifth;
		expect(savedSummaries).toEqual([{ id: 'round-1', summary: firstRecap }, { id: 'round-2', summary: 'Second recap' }]);

		const regenerate = store.generate(store.rounds.find(r => r.messages[0].id === '4')!);
		for (let i = 0; i < 100 && calls.length < 5; i++) await Promise.resolve();
		expect(calls[4].source).toBe('threads');
		const regeneratedPrompt = calls[4].messages[0].content;
		expect(regeneratedPrompt).toContain('First recap');
		expect(regeneratedPrompt).toContain('Turn 2');
		expect(regeneratedPrompt).not.toContain('Second recap');
		expect(regeneratedPrompt).not.toContain('Turn 5');
		store.cancel();
		calls[4].resolve({ content: JSON.stringify(feed) });
		await regenerate;
	});

	test('counts summary reasoning and response as they arrive and resets for each model call', async () => {
		await open();
		summaryModel = 'summary-test';
		store.rounds = [previous(), { ...previous(), id: 'second', messages: [{ ...previous().messages[0], ...path[1], role: 'assistant' }] }];
		store.selected = ['3'];
		threadsConfigStore.value = { ...DEFAULT_THREADS_CONFIG, previousRounds: 1, summarizeOlderRounds: true };
		const generation = store.generate();
		for (let i = 0; i < 100 && calls.length < 1; i++) await Promise.resolve();
		expect(calls[0].target).toEqual({ engine: THREADS_SUMMARY_POINT });
		expect(tokenCalls).toContainEqual({ text: calls[0].messages[0].content, model: summaryModel });
		expect(store.summaryProgress).toEqual({ current: 1, total: 2 });
		calls[0].onThinkingToken('Planning recap');
		calls[0].onToken('First ');
		calls[0].onToken('scene');
		await Bun.sleep(130);
		expect(store.tokenProgress).toEqual({ reasoning: 100, response: 100 });
		expect(tokenCalls).toContainEqual({ text: 'Planning recap', model: summaryModel });
		expect(tokenCalls).toContainEqual({ text: 'First scene', model: summaryModel });
		calls[0].resolve({ content: 'First recap' });
		for (let i = 0; i < 100 && calls.length < 2; i++) await Promise.resolve();
		expect(store.summaryProgress).toEqual({ current: 2, total: 2 });
		expect(store.tokenProgress).toEqual({ reasoning: null, response: null });
		calls[0].onThinkingToken('Late first summary chunk');
		calls[1].onToken('Second scene');
		await Bun.sleep(130);
		expect(store.tokenProgress).toEqual({ reasoning: null, response: 100 });
		expect(tokenCalls).toContainEqual({ text: 'Second scene', model: summaryModel });
		expect(tokenCalls.some(({ text }) => text.includes('Late first summary chunk'))).toBe(false);
		calls[1].resolve({ content: 'Second recap' });
		for (let i = 0; i < 100 && calls.length < 3; i++) await Promise.resolve();
		expect(calls[2].source).toBe('threads');
		expect(calls[2].target).toEqual({ engine: 'threads' });
		expect(tokenCalls).toContainEqual({ text: calls[2].messages[0].content, model: 'test' });
		expect(store.summaryProgress).toBeNull();
		expect(store.tokenProgress).toEqual({ reasoning: null, response: null });
		calls[2].resolve({ content: JSON.stringify(feed) });
		await generation;
	});

	test('uses the summary connection context window when checking older scenes', async () => {
		await open();
		store.rounds = [previous()];
		store.selected = ['2'];
		threadsConfigStore.value = { ...DEFAULT_THREADS_CONFIG, previousRounds: 1, summarizeOlderRounds: true };
		summaryBudget = 99;
		await store.generate();
		expect(calls).toHaveLength(0);
		expect(store.error).toContain('summary model’s context window');
	});

	test('cancelling an in-flight summary prevents it from being saved or starting a feed call', async () => {
		await open();
		store.rounds = [previous()];
		store.selected = ['2'];
		threadsConfigStore.value = { ...DEFAULT_THREADS_CONFIG, previousRounds: 1, summarizeOlderRounds: true };
		const generation = store.generate();
		for (let i = 0; i < 100 && !calls.length; i++) await Promise.resolve();
		expect(calls[0].source).toBe('threads-summary');
		calls[0].onToken('Partial summary pending');
		store.cancel();
		calls[0].resolve({ content: 'A late summary' });
		await generation;
		expect(store.tokenProgress).toEqual({ reasoning: null, response: null });
		expect(calls[0].signal.aborted).toBe(true);
		expect(calls).toHaveLength(1);
		expect(savedSummaries).toHaveLength(0);
		expect(store.selected).toEqual(['2']);
	});

	test('Threads fields resolve live macros in the preview and the request while saving raw text',async()=>{
		const {characterLibraryStore}=await import('#lib/stores/characterLibrary.svelte.ts');
		const entry:any={id:'threads-test-persona',type:'persona',identity:{name:'Persona card',alias:'Aster',pronouns:{subjective:'she'}},data:{traits:{}}};
		characterLibraryStore.entries.push(entry);
		try {
			fakeChat.activeChat.featureState=JSON.stringify({persona:entry.id});
			const notes='{{user}} told {{char}} that {{sub}} would return. Latest: {{lastMessage}}.';
			const expandedNotes='Aster told Narrator that she would return. Latest: Turn 5.';
			const ao3={...emptyAo3Information(),enabled:true,summary:'{{user}} returns.',relationships:'{{char}}/{{user}}'};
			const newLabel='{{user}} returns';
			const opening=store.load('a');
			reads.shift()!.resolve({...empty(),notes,ao3,rounds:[{...previous(),label:'{{char}} opens: {{lastMessage}}'}]});
			await opening;
			store.label=newLabel;
			store.selected=['2','5'];
			const original=featurePromptsStore.activeThreadsPrompt;
			const visible=DEFAULT_THREADS_INSTRUCTIONS+'\nScene recap for {{userLower}}: {{chatHistoryLast1}}.';
			const template=visible+'{{//private feed instruction {{user}}}}';
			featurePromptsStore.state={...featurePromptsStore.state,threadsPrompts:{
				...featurePromptsStore.threadsPrompts,
				prompts:featurePromptsStore.threadsPrompts.prompts.map(p=>p.id===original.id?{...p,content:template}:p)
			}};
			const expected=visible.replaceAll('{{user}}','Aster').replace('{{userLower}}','aster').replace('{{chatHistoryLast1}}','Narrator: Turn 5');
			expect(store.promptPreview!.instructions).toBe(expected);
			expect(store.promptPreview!.notes).toBe(expandedNotes);
			expect(store.promptPreview!.ao3.relationships).toBe('Narrator/Aster');
			expect(store.promptPreview!.label).toBe('Aster returns');
			expect(store.promptPreview!.previous[0].label).toBe('Narrator opens: Turn 1');
			expect(store.displayedLabels.get('previous')).toBe('Narrator opens: Turn 1');
			expect(store.instructions).toBe(template);
			const {p}=await start();
			expect(calls[0].messages[0].content).toContain(expected);
			expect(calls[0].messages[0].content).toContain(`# Fandom notes\n\n${expandedNotes}`);
			expect(calls[0].messages[0].content).toContain('## Aster returns');
			expect(calls[0].messages[0].content).not.toContain('\nSummary:');
			expect(calls[0].messages[0].content).toContain('Relationships: Narrator/Aster');
			expect(calls[0].messages[0].content).not.toContain('{{user}}');
			calls[0].resolve({content:JSON.stringify(feed)});await p;
			expect(store.notes).toBe(notes);
			expect(store.ao3).toEqual(ao3);
			expect(saved[0].label).toBe(newLabel);
		} finally {
			const index=characterLibraryStore.entries.findIndex(item=>item.id===entry.id);
			if(index>=0)characterLibraryStore.entries.splice(index,1);
		}
	});
	test('ordinary panel reopens reuse data and preserve scene selection and notes',async()=>{
		await open();store.rounds=[previous()];store.selected=['2','5'];store.label='Next chapter';store.notes='A local note';store.tab='make';
		await store.ensureLoaded('a');
		expect(reads).toHaveLength(0);expect(store.loaded).toBe(true);expect(store.rounds).toHaveLength(1);
		expect(store.selected).toEqual(['2','5']);expect(store.label).toBe('Next chapter');expect(store.notes).toBe('A local note');expect(store.tab).toBe('make');
	});
	test('rapid panel reopens share the active read, while live sync explicitly reloads',async()=>{
		const opening=store.ensureLoaded('a'),reopening=store.ensureLoaded('a');expect(reads).toHaveLength(1);
		reads.shift()!.resolve({...empty(),notes:'Initial notes'});await Promise.all([opening,reopening]);
		await store.ensureLoaded('a');expect(reads).toHaveLength(0);
		const sync=store.syncReload();expect(reads).toHaveLength(1);
		reads.shift()!.resolve({...empty(),notes:'Another device edited this'});await sync;
		expect(store.notes).toBe('Another device edited this');
	});
	test('live refresh keeps Feed and Make loaded and preserves the viewed episode when new rounds arrive',async()=>{
		for (const tab of ['feed','make'] as const) {
			await open();const round=previous();store.rounds=[round];store.viewedRoundId=round.id;
			store.tab=tab;store.selected=['2','5'];store.label='Next scene';
			const sync=store.syncReload();
			expect(store.loaded).toBe(true);expect(store.refreshing).toBe(true);expect(store.rounds).toEqual([round]);
			await store.ensureLoaded('a');expect(reads).toHaveLength(1);
			reads.shift()!.resolve({...empty(),rounds:[round,{...round,id:'new-from-another-device'}]});await sync;
			expect(store.loaded).toBe(true);expect(store.refreshing).toBe(false);expect(store.viewedRoundId).toBe(round.id);
			expect(store.rounds).toHaveLength(2);expect(store.tab).toBe(tab);expect(store.selected).toEqual(['2','5']);expect(store.label).toBe('Next scene');
		}
	});
	test('a failed refresh keeps the feed and generation error, and can be retried',async()=>{
		await open();const round=previous();store.rounds=[round];store.viewedRoundId=round.id;store.error='Save failed';
		const sync=store.syncReload();reads.shift()!.reject(new Error('Offline'));await sync;
		expect(store.loaded).toBe(true);expect(store.refreshing).toBe(false);expect(store.rounds).toEqual([round]);
		expect(store.viewedRoundId).toBe(round.id);expect(store.loadError).toBe('Offline');expect(store.error).toBe('Save failed');
		const retry=store.load('a');expect(store.loaded).toBe(true);expect(store.loadError).toBe('');
		reads.shift()!.resolve({...empty(),rounds:[{...round,label:'Updated'}]});await retry;
		expect(store.rounds[0].label).toBe('Updated');expect(store.loadError).toBe('');expect(store.error).toBe('Save failed');
	});
	test('the picker starts at the newest round and falls back only when its viewed round disappears',async()=>{
		const first=previous(),newest={...first,id:'newest'};
		const opening=store.load('a');reads.shift()!.resolve({...empty(),rounds:[first,newest]});await opening;
		expect(store.viewedRoundId).toBe(newest.id);store.viewedRoundId=first.id;
		const sync=store.syncReload();reads.shift()!.resolve({...empty(),rounds:[newest]});await sync;
		expect(store.viewedRoundId).toBe(newest.id);
		const next=store.load('b');expect(store.loaded).toBe(false);expect(store.refreshing).toBe(false);expect(store.viewedRoundId).toBeNull();
		reads.shift()!.resolve(empty());await next;expect(store.viewedRoundId).toBeNull();
	});
	test('an older refresh cannot clear a newer refresh or publish a stale error',async()=>{
		await open();const older=store.syncReload(),newer=store.syncReload();
		reads.shift()!.reject(new Error('Stale error'));await older;
		expect(store.loaded).toBe(true);expect(store.refreshing).toBe(true);expect(store.loadError).toBe('');
		reads.shift()!.resolve(empty());await newer;expect(store.refreshing).toBe(false);
	});
	test('a stale refresh cannot remove a thread saved while it was in flight',async()=>{
		await open();const refresh=store.syncReload();
		store.pending={input:{id:'new-round',chatId:'a',label:'New',messages:previous().messages,feed,branchLeafId:'5'}};
		await store.saveResult();reads.shift()!.resolve(empty());await refresh;
		expect(store.rounds.map(round=>round.id)).toEqual(['new-round']);expect(store.viewedRoundId).toBe('new-round');
	});
	test('a stale refresh cannot resurrect deleted rounds or a reset continuity',async()=>{
		for (const reset of [false,true]) {
			await open();const round=previous();store.rounds=[round];const refresh=store.syncReload();
			if(reset)await store.resetContinuity('a',[round]);else await store.remove(round);
			reads.shift()!.resolve({...empty(),rounds:[round]});await refresh;
			expect(store.rounds).toEqual([]);expect(store.viewedRoundId).toBeNull();
		}
	});
	test('notes saved successfully during a read cannot be overwritten by its old metadata',async()=>{
		await open();const refresh=store.syncReload();
		store.updateNotes({notes:'Saved now',promptId:'local-prompt'});await store.flushNotes();
		reads.shift()!.resolve({...empty(),notes:'Old notes',promptId:'old-prompt',ao3:{...emptyAo3Information(),title:'Remote title'}});await refresh;
		expect(store.notes).toBe('Saved now');expect(store.promptId).toBe('local-prompt');expect(store.ao3.title).toBe('Remote title');
	});
	test('a read started during a notes save retains the edit even after that save completes',async()=>{
		await open();let release!:()=>void;notesGate=new Promise<void>(resolve=>release=resolve);
		store.updateNotes({notes:'Latest note',promptId:null,ao3:{...emptyAo3Information(),title:'Local title'}});
		const writing=store.flushNotes(),refresh=store.syncReload();release();await writing;
		reads.shift()!.resolve({...empty(),notes:'Old note',promptId:'old-prompt'});await refresh;
		expect(store.notes).toBe('Latest note');expect(store.promptId).toBeNull();expect(store.ao3.title).toBe('Local title');
	});
	test('reopening during generation does not restart or interrupt the model call',async()=>{
		await open();const {p}=await start();expect(calls).toHaveLength(1);
		await store.ensureLoaded('a');expect(reads).toHaveLength(0);expect(calls).toHaveLength(1);
		expect(calls[0].signal.aborted).toBe(false);expect(store.phase).toBe('generating');
		calls[0].resolve({content:JSON.stringify(feed)});await p;
		expect(saved).toHaveLength(1);expect(store.rounds).toHaveLength(1);expect(store.phase).toBe('idle');
	});
	test('a failed initial read can be retried on the next opening',async()=>{
		const opening=store.ensureLoaded('a');reads.shift()!.reject(new Error('Offline'));await opening;
		expect(store.loaded).toBe(false);expect(store.loadError).toBe('Offline');
		const retry=store.ensureLoaded('a');expect(reads).toHaveLength(1);
		reads.shift()!.resolve(empty());await retry;expect(store.loaded).toBe(true);expect(store.loadError).toBe('');
	});
	test('switching chats rejects late data without duplicating the new chat read',async()=>{
		const a=store.ensureLoaded('a'),b=store.ensureLoaded('b');expect(reads).toHaveLength(2);
		reads[0].resolve({...empty(),notes:'A'});await a;
		const reopening=store.ensureLoaded('b');expect(reads).toHaveLength(2);expect(store.loaded).toBe(false);
		reads[1].resolve({...empty(),notes:'B'});await Promise.all([b,reopening]);
		expect(store.chatId).toBe('b');expect(store.notes).toBe('B');
		await store.ensureLoaded(null);expect(store.chatId).toBeNull();expect(store.rounds).toEqual([]);expect(store.notes).toBe('');
	});
	test('reset restores all source messages, including hidden ones, and preserves selection and notes',async()=>{
		await open();store.rounds=[previous()];store.selected=['2'];store.notes='Keep notes';store.promptId='chosen';
		expect(store.available.map(m=>m.id)).not.toContain('1');
		await store.resetContinuity('a',[{id:'previous',revision:1}]);
		expect(resets).toEqual([{chatId:'a',expected:[{id:'previous',revision:1}]}]);
		expect(store.rounds).toEqual([]);expect(store.available.map(m=>m.id)).toEqual(['1','2','3','4','5']);
		expect(store.available[1].excludedFromPrompt).toBe(true);expect(store.selected).toEqual(['2']);
		expect(store.notes).toBe('Keep notes');expect(store.promptId).toBe('chosen');expect(store.tab).toBe('make');
	});
	test('reset failure preserves rounds and reports the error',async()=>{
		await open();const round=previous();store.rounds=[round];
		resetGate=Promise.reject(new Error('Continuity changed'));
		await store.resetContinuity('a',[round]);
		expect(store.rounds).toEqual([round]);expect(store.error).toBe('Continuity changed');expect(store.busy).toBe(false);
	});
	test('reset ignores another chat or busy state and does not clear a newly opened chat',async()=>{
		await open();store.rounds=[previous()];await store.resetContinuity('b',[]);
		store.phase='generating';await store.resetContinuity('a',[]);expect(resets).toHaveLength(0);store.phase='idle';
		let release!:()=>void;resetGate=new Promise<void>(resolve=>release=resolve);
		const reset=store.resetContinuity('a',[]),next=store.load('b');
		const round={...previous(),id:'other',chatId:'b'};reads.shift()!.resolve({...empty(),rounds:[round]});await next;
		expect(store.busy).toBe(false);
		fakeChat.activeChat={id:'b'};fakeChat.currentChatState={chat:{id:'b'},activePath:path,allMessages:path};
		const {p}=await start();
		expect(store.phase).toBe('generating');
		release();await reset;
		expect(store.chatId).toBe('b');expect(store.rounds).toEqual([round]);
		expect(store.phase).toBe('generating');
		calls[0].resolve({content:JSON.stringify(feed)});await p;
	});
	test('late loads cannot replace the next chat',async()=>{
		const a=store.load('a'),b=store.load('b');reads[1].resolve({...empty(),notes:'B'});await b;reads[0].resolve({...empty(),notes:'A'});await a;
		expect(store.chatId).toBe('b');expect(store.notes).toBe('B');
	});
	test('saving the old chat’s notes cannot suppress loading the next chat’s metadata',async()=>{
		await open();let release!:()=>void;notesGate=new Promise<void>(resolve=>release=resolve);
		store.updateNotes({notes:'A note'});const writing=store.flushNotes();
		const next=store.load('b');reads.shift()!.resolve({...empty(),notes:'B note',ao3:{...emptyAo3Information(),title:'B title'}});await next;
		expect(store.notes).toBe('B note');expect(store.ao3.title).toBe('B title');release();await writing;
	});
	test('returning to a chat during a slow notes save keeps its local edits visible',async()=>{
		await open();let release!:()=>void;notesGate=new Promise<void>(resolve=>release=resolve);
		store.updateNotes({notes:'Latest local note'});const writing=store.flushNotes();
		const b=store.load('b');reads.shift()!.resolve(empty());await b;
		const a=store.load('a');reads.shift()!.resolve({...empty(),notes:'Older stored note'});await a;
		expect(store.notes).toBe('Latest local note');release();await writing;
	});
	test('a failed notes write cannot be retried over a newer queued edit', async () => {
		await open();
		let rejectOld!: (error: Error) => void;
		notesGates.push(new Promise<void>((_, reject) => { rejectOld = reject; }));
		store.updateNotes({ notes: 'Older edit' });
		const older = store.flushNotes().catch(() => {});
		store.updateNotes({ notes: 'Newer edit' });
		const newer = store.flushNotes();
		rejectOld(new Error('Disconnected'));
		await Promise.all([older, newer]);
		await store.flushNotes();
		expect(notesWrites.map(write => write.notes)).toEqual(['Older edit', 'Newer edit']);
	});
	test('a slow or failed notes write in the previous chat cannot block generation in the next chat', async () => {
		await open();
		let rejectOld!: (error: Error) => void;
		notesGates.push(new Promise<void>((_, reject) => { rejectOld = reject; }));
		store.updateNotes({ notes: 'Keep this edit for chat A' });
		const older = store.flushNotes().catch(() => {});
		try {
			fakeChat.activeChat = { id: 'b' };
			fakeChat.currentChatState = { chat: { id: 'b' }, activePath: path, allMessages: path };
			const opening = store.load('b');
			reads.shift()!.resolve(empty());
			await opening;
			const { p } = await start();
			expect(calls).toHaveLength(1);
			calls[0].resolve({ content: JSON.stringify(feed) });
			await p;
			expect(saved[0].chatId).toBe('b');
		} finally {
			rejectOld(new Error('Disconnected'));
			await older;
		}
		const back = store.load('a');
		reads.shift()!.resolve(empty());
		await back;
		expect(store.notes).toBe('Keep this edit for chat A');
	});
	test('an older write cannot clear a pending return to the same note text', async () => {
		await open();
		let releaseOld!: () => void;
		let releaseLatest!: () => void;
		notesGates.push(new Promise<void>(resolve => { releaseOld = resolve; }), Promise.resolve(),
			new Promise<void>(resolve => { releaseLatest = resolve; }));
		store.updateNotes({ notes: 'First text' });
		const older = store.flushNotes();
		store.updateNotes({ notes: 'Intermediate text' });
		const intermediate = store.flushNotes();
		store.updateNotes({ notes: 'First text' });
		const latest = store.flushNotes();
		try {
			releaseOld();
			await Promise.all([older, intermediate]);
			const sync = store.syncReload();
			reads.shift()!.resolve({ ...empty(), notes: 'Intermediate text' });
			await sync;
			expect(store.notes).toBe('First text');
		} finally {
			releaseLatest();
			await latest;
		}
	});
	test('preview and generation use the same available selection after another device saves a round', async () => {
		await open();
		store.selected = ['2', '5'];
		const other = { ...previous(), messages: [{ ...previous().messages[0], ...path[1], role: 'assistant' as const }] };
		const sync = store.syncReload();
		reads.shift()!.resolve({ ...empty(), rounds: [other] });
		await sync;
		expect(store.selectedCount).toBe(1);
		expect(store.promptPreview?.messages.map(m => m.id)).toEqual(['5']);
		const generating = store.generate();
		for (let i = 0; i < 100 && !calls.length; i++) await Promise.resolve();
		expect(calls).toHaveLength(1);
		calls[0].resolve({ content: JSON.stringify(feed) });
		await generating;
		expect(saved[0].messages.map(m => m.id)).toEqual(['5']);
	});
	test('sparse and hidden selections reach the model and save, unused gaps do not',async()=>{
		await open();const {p}=await start();expect(calls).toHaveLength(1);
		const prompt=calls[0].messages[0].content;expect(prompt).toContain('Turn 2');expect(prompt).toContain('Turn 5');expect(prompt).not.toContain('Turn 3');
		calls[0].resolve({content:JSON.stringify(feed)});await p;
		expect(saved[0].messages.map(m=>m.id)).toEqual(['2','5']);expect(store.rounds).toHaveLength(1);expect(store.selected).toEqual([]);expect(store.tab).toBe('feed');
		expect(store.viewedRoundId).toBe(store.rounds[0].id);
	});
	test('long picker ranges and sparse selections reach preview and generation beyond the first 50 rows',async()=>{
		await open();
		const longPath=Array.from({length:200},(_,i)=>({id:String(i+1),parentId:i ? String(i) : null,role:'assistant',content:`Source message ${i+1}.`,excludedFromPrompt:i===99}));
		fakeChat.currentChatState={chat:{id:'a'},activePath:longPath,allMessages:longPath};
		store.rounds=[previous()];
		store.toggle('2');store.toggle('175',true);store.toggle('200');
		const expected=[...longPath.slice(1,175),longPath[199]].map(m=>m.id);
		expect(store.available).toHaveLength(199);
		expect(store.selected).toEqual(expected);expect(store.selectedCount).toBe(175);
		expect(store.promptPreview!.messages.map(m=>m.id)).toEqual(expected);
		expect(store.promptPreview!.messages.find(m=>m.id==='100')?.content).toBe('Source message 100.');
		const generating=store.generate();for(let i=0;i<100 && !calls.length;i++)await Promise.resolve();
		expect(calls).toHaveLength(1);
		const prompt=calls[0].messages[0].content;
		expect(prompt).toContain('Source message 175.');expect(prompt).toContain('Source message 200.');expect(prompt).not.toContain('Source message 176.');
		calls[0].resolve({content:JSON.stringify(feed)});await generating;
		expect(saved[0].messages.map(m=>m.id)).toEqual(expected);
	});
	test('the selection meter previews the same full prompt as generation without calling the model',async()=>{
		expect(store.promptPreview).toBeNull();await open();expect(store.promptPreview?.messages).toEqual([]);
		store.rounds=[previous()];store.selected=['5','2'];store.label='Current scene';store.notes='A reader note';
		store.ao3={...emptyAo3Information(),enabled:true,title:'Story metadata'};
		const input=store.promptPreview!;
		expect(input.messages.map(m=>m.content)).toEqual(['Turn 2','Turn 5']);
		expect(input.notes).toBe('A reader note');expect(input.previous).toHaveLength(1);
		expect(calls).toHaveLength(0);expect(saved).toHaveLength(0);
		const {threadsPrompt}=await import('#shared/threads/model.ts');
		const expected=threadsPrompt(input);const {p}=await start();
		expect(calls[0].messages[0].content).toBe(expected);
		expect(expected).toContain('# Previous context\n\n## Prior scene\nTurn 1');
		expect(expected).toContain('# Recent context\n\n## Current scene\nTurn 2\n\nTurn 5');
		store.cancel();calls[0].resolve({content:JSON.stringify(feed)});await p;
		store.clearSelection();expect(store.promptPreview?.messages).toEqual([]);expect(store.promptPreview?.previous).toHaveLength(1);
	});
	test('streams separate model-aware reasoning and response estimates and refreshes from the final result',async()=>{
		await open();const {p}=await start();const call=calls[0];
		expect(store.tokenProgress).toEqual({reasoning:null,response:null});
		call.onThinkingToken('First ');call.onThinkingToken('thought');call.onToken('{"title":');
		await new Promise(resolve=>setTimeout(resolve,130));
		expect(store.tokenProgress).toEqual({reasoning:100,response:100});
		expect(tokenCalls).toContainEqual({text:'First thought',model:'test'});
		expect(tokenCalls).toContainEqual({text:'{"title":',model:'test'});
		const content=JSON.stringify(feed);call.resolve({content,thinking:'Complete thought'});await p;
		expect(tokenCalls).toContainEqual({text:'Complete thought',model:'test'});
		expect(tokenCalls).toContainEqual({text:content,model:'test'});
	});
	test('late progress and queued counts cannot update a cancelled generation or a different chat',async()=>{
		await open();const {p}=await start();const call=calls[0];call.onThinkingToken('Pending thought');
		store.cancel();const next=store.load('b');reads.shift()!.resolve(empty());await next;
		call.onToken('Late response');await new Promise(resolve=>setTimeout(resolve,130));
		expect(store.tokenProgress).toEqual({reasoning:null,response:null});
		call.resolve({content:JSON.stringify(feed)});await p;expect(saved).toHaveLength(0);
	});
	test('invalid JSON consumes no messages and preserves selection',async()=>{
		await open();const {p}=await start();calls[0].resolve({content:'not json'});await p;
		expect(saved).toHaveLength(0);expect(store.usedIds.size).toBe(0);expect(store.selected).toEqual(['5','2']);expect(store.error).toContain('JSON');
	});
	test('a chat prompt overrides the engine selection without changing it',async()=>{
		await open();featurePromptsStore.state={...featurePromptsStore.state,threadsPrompts:{activeId:'engine',prompts:[{id:'engine',name:'Engine',content:'ENGINE INSTRUCTIONS'},{id:'chat',name:'Chat',content:'CHAT INSTRUCTIONS'}]}};
		store.promptId='chat';const {p}=await start();
		expect(calls[0].messages[0].content).toContain('CHAT INSTRUCTIONS');expect(calls[0].messages[0].content).not.toContain('ENGINE INSTRUCTIONS');
		expect(featurePromptsStore.activeThreadsPrompt.id).toBe('engine');
		store.cancel();calls[0].resolve({content:JSON.stringify(feed)});await p;
	});
	test('unset and deleted chat presets fall back to the engine prompt',async()=>{
		featurePromptsStore.state={...featurePromptsStore.state,threadsPrompts:{activeId:'engine',prompts:[{id:'engine',name:'Engine',content:'ENGINE INSTRUCTIONS'}]}};
		for(const id of [null,'deleted']){
			await open();store.promptId=id;const before=calls.length;
			store.selected=['5','2'];const p=store.generate();for(let i=0;i<100 && calls.length===before;i++)await Promise.resolve();
			expect(calls.at(-1)!.messages[0].content).toContain('ENGINE INSTRUCTIONS');
			store.cancel();calls.at(-1)!.resolve({content:JSON.stringify(feed)});await p;
		}
	});
	test('an explicit return to the engine default survives a stale reload during a pending write',async()=>{
		await open();let release!:()=>void;notesGate=new Promise<void>(resolve=>release=resolve);
		store.updateNotes({promptId:'old'});const writing=store.flushNotes();store.updateNotes({promptId:null});
		const reloading=store.load('a');reads.shift()!.resolve({...empty(),promptId:'old'});await reloading;
		expect(store.promptId).toBeNull();release();await writing;await store.flushNotes();expect(store.promptId).toBeNull();
		const next=store.load('b');reads.shift()!.resolve({...empty(),promptId:'other'});await next;expect(store.promptId).toBe('other');
	});
	test('counts the complete prompt with the feed model and captures the branch at generation time',async()=>{
		await open();store.rounds=[previous()];
		const {p}=await start();expect(calls).toHaveLength(1);
		expect(tokenCalls).toEqual([{text:calls[0].messages[0].content,model:'test'}]);
		expect(calls[0].messages[0].content).toContain('# Previous context');expect(calls[0].messages[0].content).toContain('# Fandom continuity');
		calls[0].resolve({content:JSON.stringify(feed)});await p;expect(saved[0].branchLeafId).toBe('5');
	});
	test('cancelling during the final context window check never starts a model call',async()=>{
		await open();store.rounds=[previous()];store.selected=['2','5'];
		const p=store.generate();for(let i=0;i<100 && !tokenCalls.length;i++)await Promise.resolve();
		expect(tokenCalls.length).toBeGreaterThan(0);store.cancel();await p;expect(calls).toHaveLength(0);expect(saved).toHaveLength(0);
	});
	test('partial scenes on another continuation do not hide shared turns, but a prefix-only overlap is rejected before billing',async()=>{
		await open();const old=previous();old.messages.push({...old.messages[0],id:'old-end'});
		store.rounds=[old];fakeChat.currentChatState.allMessages=[...path,{id:'old-end',parentId:'2'}];
		expect(store.available.some(m=>m.id==='1')).toBe(true);store.selected=['1'];await store.generate();
		expect(calls).toHaveLength(0);expect(store.error).toContain('overlap');
	});
	test('save failures retain the valid feed and retry without another generation',async()=>{
		await open();failSave=true;const {p}=await start();calls[0].resolve({content:JSON.stringify(feed)});await p;
		expect(store.pending).not.toBeNull();expect(store.error).toBe('Disconnected');
		failSave=false;await store.saveResult();expect(calls).toHaveLength(1);expect(saved[0].id).toBe(saved[1].id);expect(store.rounds).toHaveLength(1);expect(store.pending).toBeNull();
	});
	test('regenerating an existing feed keeps the next scene drafted in Make', async () => {
		await open();
		const round = previous();
		store.rounds = [round];
		store.selected = ['2', '5'];
		store.label = 'Next scene';
		const generating = store.generate(round);
		for (let i = 0; i < 100 && !calls.length; i++) await Promise.resolve();
		expect(calls).toHaveLength(1);
		calls[0].resolve({ content: JSON.stringify(feed) });
		await generating;
		expect(store.rounds[0].versions).toHaveLength(2);
		expect(store.viewedRoundId).toBe(round.id);
		expect(store.selected).toEqual(['2', '5']);
		expect(store.label).toBe('Next scene');
	});
	test('cancellation and chat changes ignore even a late successful completion',async()=>{
		for(const switchChat of [false,true]){
			await open();const {p}=await start();const call=calls.at(-1)!;
			if(switchChat){fakeChat.activeChat={id:'b'};fakeChat.currentChatState={chat:{id:'b'},activePath:[]};const next=store.load('b');reads.shift()!.resolve(empty());await next;}else store.cancel();
			expect(call.signal.aborted).toBe(true);call.resolve({content:JSON.stringify(feed)});await p;expect(saved).toHaveLength(0);expect(store.phase).toBe('idle');
			fakeChat.activeChat={id:'a'};fakeChat.currentChatState={chat:{id:'a'},activePath:path,allMessages:path};
		}
	});
});
