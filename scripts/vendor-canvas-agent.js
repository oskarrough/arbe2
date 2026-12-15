/** Refreshes modules/canvas/agent from tldraw's agent starter kit (`actions.schema.json` + `LICENSE.md`).
 *   git clone https://github.com/tldraw/agent-template <upstream>
 *   npm i --prefix <tools> typescript tldraw@<ours> zod@4 react@<ours> react-dom@<ours>
 *   node scripts/vendor-canvas-agent.js <upstream> <tools> */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [upstream, tools] = process.argv.slice(2).map((dir) => path.resolve(dir))
if (!upstream || !tools) throw new Error('usage: vendor-canvas-agent.js <upstream> <tools>')

const requireFromTools = createRequire(path.join(tools, 'x.js'))
const ts = requireFromTools('typescript')
const out = path.resolve(import.meta.dirname, '../modules/canvas/agent')

const FILES = [
	'shared/types/ids-schema.ts',
	'shared/format/FocusedColor.ts',
	'shared/format/FocusedFill.ts',
	'shared/format/FocusedFontSize.ts',
	'shared/format/FocusedGeoShapeType.ts',
	'shared/format/FocusedShape.ts',
	'shared/format/convertFocusedShapeToTldrawShape.ts',
	'shared/format/convertTldrawShapeToFocusedShape.ts',
	'shared/format/convertTldrawShapeToBlurryShape.ts',
	'shared/format/convertTldrawShapesToPeripheralShapes.ts',
	'shared/schema/AgentActionSchemas.ts',
	'client/AgentHelpers.ts',
	'client/agent/managers/BaseAgentManager.ts',
	'client/agent/managers/AgentLintManager.ts',
	'client/actions/AgentActionUtil.ts',
	...[
		'Create',
		'Update',
		'Delete',
		'Move',
		'Label',
		'Resize',
		'Rotate',
		'Align',
		'Distribute',
		'Stack',
		'Place',
		'BringToFront',
		'SendToBack',
		'Pen',
	].map((name) => `client/actions/${name}ActionUtil.ts`),
]
const ACTIONS = ['CreateAction', 'UpdateAction', 'DeleteAction', 'MoveAction', 'LabelAction']

const scratch = path.join(tools, 'ported')
rmSync(scratch, { recursive: true, force: true })
mkdirSync(scratch, { recursive: true })
mkdirSync(out, { recursive: true })
writeFileSync(path.join(scratch, 'package.json'), '{"type":"module"}')

const compilerOptions = {
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	verbatimModuleSyntax: false,
	useDefineForClassFields: true,
}
for (const file of FILES) {
	const { outputText } = ts.transpileModule(readFileSync(path.join(upstream, file), 'utf8'), {
		compilerOptions,
	})
	const target = path.join(scratch, file.replace(/\.ts$/, '.js'))
	mkdirSync(path.dirname(target), { recursive: true })
	writeFileSync(target, outputText.replace(/from '(\.[^']*)'/g, "from '$1.js'"))
}
cpSync(path.join(upstream, 'LICENSE.md'), path.join(out, 'LICENSE.md'))

const schemas = await import(
	pathToFileURL(path.join(scratch, 'shared/schema/AgentActionSchemas.js')).href
)
const { z } = await import(pathToFileURL(requireFromTools.resolve('zod')).href)
const schema = z.toJSONSchema(z.union(ACTIONS.map((name) => schemas[name])), {
	override: ({ jsonSchema }) => {
		delete jsonSchema._systemPromptCategory
	},
})
delete schema.$schema
writeFileSync(path.join(out, 'actions.schema.json'), `${JSON.stringify(schema, null, '\t')}\n`)
rmSync(scratch, { recursive: true, force: true })

const commit = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], {
	encoding: 'utf8',
}).trim()
console.log(`wrote the schema of ${ACTIONS.length} actions from ${commit}`)
