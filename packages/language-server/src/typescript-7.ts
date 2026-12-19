import { basename, dirname } from "node:path";
import type * as Sync70 from "typescript-7-0/unstable/sync";
import type { createFileSystemLayer } from "typescript/fs";
import type * as Sync from "typescript/sync";
import {
	entriesWith,
	lineAndCharacter,
	type Member,
	samePath,
	type TypeScriptProject,
	virtualPath,
} from "./typescript.js";

/** `TypeFormatFlags.NoTruncation`, so long types are written in full. */
const NO_TRUNCATION = 1;

type Changes = { created?: string[]; changed: string[]; deleted?: string[] };

/** TypeScript 7.0 reads the virtual file through filesystem callbacks. */
export const openTypeScript70 = (
	sync: Pick<typeof Sync70, "API" | "SymbolFlags">,
	configPath: string,
): TypeScriptProject => {
	let virtual = "";
	let text = "";
	const api = new sync.API({
		cwd: dirname(configPath),
		fs: {
			readFile: (path) => (samePath(path, virtual) ? text : undefined),
			fileExists: (path) => (samePath(path, virtual) ? true : undefined),
			getAccessibleEntries: (folder) =>
				virtual && samePath(folder, dirname(virtual))
					? entriesWith(folder, basename(virtual))
					: undefined,
		},
	});
	virtual = virtualPath(configPath, api.parseConfigFile(configPath).fileNames);
	let snapshot = api.updateSnapshot({ openProjects: [configPath] });
	return queries({
		virtual,
		optionalFlag: sync.SymbolFlags.Optional,
		current: () => snapshot.getProject(configPath),
		update(source, fileChanges) {
			text = source;
			snapshot.dispose();
			snapshot = api.updateSnapshot({ fileChanges });
		},
		close() {
			snapshot.dispose();
			api.close();
		},
	});
};

/** From 7.1 the virtual file is an overlay on the project's files in each snapshot. */
export const openTypeScript7 = (
	sync: Pick<typeof Sync, "API" | "SymbolFlags">,
	layer: typeof createFileSystemLayer,
	configPath: string,
): TypeScriptProject => {
	const api = new sync.API({ cwd: dirname(configPath) });
	const virtual = virtualPath(
		configPath,
		api.parseConfigFile(configPath).fileNames,
	);
	let snapshot = api.createSnapshot({
		openProjects: [configPath],
		fileSystem: layer([[virtual, ""]]),
	});
	return queries({
		virtual,
		optionalFlag: sync.SymbolFlags.Optional,
		current: () => snapshot.getConfiguredProject(configPath),
		update(source, fileNotifications) {
			const previous = snapshot;
			snapshot = previous.update({
				ensurePrograms: true,
				fileNotifications,
				fileSystem: layer([[virtual, source]]),
			});
			previous.dispose();
		},
		close() {
			snapshot.dispose();
			api.close();
		},
	});
};

const queries = ({
	virtual,
	optionalFlag,
	current,
	update,
	close,
}: {
	virtual: string;
	optionalFlag: number;
	current: () => Sync.Project | Sync70.Project | undefined;
	update: (source: string, changes: Changes) => void;
	close: () => void;
}): TypeScriptProject => {
	let text = "";
	return {
		query(source, use) {
			if (source !== text) {
				update(source, { changed: [virtual] });
				text = source;
			}
			// Both versions expose the same checker operations here, but their project classes have private fields.
			const project = current() as Sync.Project | undefined;
			if (!project?.program.getSourceFile(virtual)) return null;
			const { checker } = project;
			const typeOf = (alias: string) => {
				const at = text.indexOf(`type ${alias} =`);
				return at === -1
					? undefined
					: checker.getTypeAtPosition(virtual, at + "type ".length);
			};
			return use({
				describe: (alias) => {
					const type = typeOf(alias);
					return type
						? checker.typeToString(type, undefined, NO_TRUNCATION)
						: null;
				},
				members: (alias) => {
					const type = typeOf(alias);
					if (!type) return [];
					return checker.getPropertiesOfType(type).map((symbol): Member => {
						const node = symbol.declarations[0]?.resolve(project);
						const file = node?.getSourceFile();
						const memberType = checker.getTypeOfSymbol(symbol);
						return {
							name: symbol.name,
							optional: (symbol.flags & optionalFlag) !== 0,
							type: memberType
								? checker.typeToString(memberType, undefined, NO_TRUNCATION)
								: "unknown",
							docs: checker.getDocumentationCommentOfSymbol(symbol),
							tags: checker
								.getJsDocTagsOfSymbol(symbol)
								.map((tag) => ({ name: tag.name, text: tag.text ?? "" })),
							location:
								node && file
									? {
											path: file.fileName,
											...lineAndCharacter(file.text, node.getStart(file)),
										}
									: null,
						};
					});
				},
			});
		},
		changed(changes) {
			const paths = (kind: string) =>
				changes
					.filter((change) => change.kind === kind)
					.map((change) => change.path);
			update(text, {
				created: paths("created"),
				changed: paths("changed"),
				deleted: paths("deleted"),
			});
		},
		close,
	};
};
