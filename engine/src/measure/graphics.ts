// 量图形：走一遍 pdfjs 的 operator list，取出横线、图片，以及每段文字的绘制方式（填充 / 描边、描边线宽）。
// 文字的位置、字号、文字本身仍以 getTextContent 为准（measure/index.ts）；这里只补它给不出的东西：
//   - 伪粗体：Word 和 LuaTeX 的“加粗”是 Tr 2（填充加描边）加线宽，字体名里看不出来。
//   - 横线：描一条水平线段（LaTeX 的 \hrule、booktabs 用描边），或填一个很扁的矩形（Word 用填充）。
//   - 图片：图片对象（单位正方形经当前矩阵映射）和较大的表单对象（LaTeX 插入的 PDF 图）。
// 坐标：pt，原点在纸张左上角，y 向下。

/** pdfjs 的 OPS 表（只用到的几个）。由调用方传入，避免这里直接依赖 pdfjs 的模块。 */
export type OpsTable = Record<string, number>

/** 一次 showText 画出的一段字。 */
export interface TextPaint {
  x0: number
  x1: number
  baseline: number
  size: number
  /** 文字绘制方式（PDF Tr）：0 填充，1 描边，2 填充加描边，3 不可见…… */
  mode: number
  /** 描边线宽，pt（只在 mode 带描边时有意义）。 */
  stroke: number
  /** pdfjs 的字体 id。 */
  fontId: string
}

/** 一条横线。 */
export interface Rule {
  x0: number
  x1: number
  /** 上沿到纸张上沿，pt。 */
  top: number
  /** 粗细，pt。 */
  thickness: number
  /** 怎么画的：描边的线段，还是填充的扁矩形。 */
  how: 'stroke' | 'fill'
}

/** 一张图（位图、较大的表单对象，或矢量画的图：一簇挨在一起的形状）。 */
export interface ImageBox {
  x0: number
  x1: number
  top: number
  bottom: number
  kind: 'image' | 'form' | 'vector'
}

export interface PageGraphics {
  paints: TextPaint[]
  rules: Rule[]
  images: ImageBox[]
}

interface FontLike {
  fontMatrix?: number[]
  isType3Font?: boolean
  vertical?: boolean
}

type M = [number, number, number, number, number, number]
const ID: M = [1, 0, 0, 1, 0, 0]
/** a·b：先 b 后 a（canvas 的 transform 约定：apply(mul(a, b), p) = apply(a, apply(b, p))）。 */
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
]
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const asM = (v: unknown): M | undefined => {
  const a = v as ArrayLike<number> | null | undefined
  return a && a.length >= 6 ? [a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!] : undefined
}

/** 横线最多多粗（再粗就当成色块，不当线）、最少多长。 */
const RULE_MAX_THICK = 3
const RULE_MIN_LEN = 12
/** 表单对象至少占多大面积才当成一张图（pt²）。 */
const FORM_MIN_AREA = 2000

interface GState {
  ctm: M
  lineWidth: number
  fillWhite: boolean
  strokeWhite: boolean
  // 文字状态（q/Q 也保存它们）
  font?: FontLike
  fontId: string
  fontSize: number
  fontDirection: number
  charSpacing: number
  wordSpacing: number
  hScale: number
  leading: number
  rise: number
  mode: number
}

const isWhite = (c: unknown) => typeof c === 'string' && /^#?f{6}$/i.test(c)

/**
 * 走一页的 operator list。view 是页面框 [x0, y0, x1, y1]（PDF 坐标，y 向上）。
 * fontOf 按 id 取 pdfjs 解好的字体对象（要 fontMatrix、isType3Font）。
 */
export function walkOperators(
  opList: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  OPS: OpsTable,
  view: readonly number[],
  fontOf: (id: string) => FontLike | undefined,
): PageGraphics {
  const [vx0, vy0, , vy1] = view as [number, number, number, number]
  const H = vy1 - vy0
  const toPage = (x: number, y: number): [number, number] => [x - vx0, H - (y - vy0)]
  const out: PageGraphics = { paints: [], rules: [], images: [] }
  const shapes: Shape[] = []
  let g: GState = {
    ctm: ID,
    lineWidth: 1,
    fillWhite: false,
    strokeWhite: false,
    fontId: '',
    fontSize: 0,
    fontDirection: 1,
    charSpacing: 0,
    wordSpacing: 0,
    hScale: 1,
    leading: 0,
    rise: 0,
    mode: 0,
  }
  const stack: GState[] = []
  // 文字矩阵、行首位置（BT 内），不进 q/Q
  let tm: M = ID
  let tx = 0
  let ty = 0
  let lineX = 0
  let lineY = 0
  const formStack: { x0: number; x1: number; top: number; bottom: number; drew: boolean }[] = []
  const markDrew = () => {
    for (const f of formStack) f.drew = true
  }

  const ctmScaleX = () => Math.hypot(g.ctm[0], g.ctm[1])
  const ctmScaleY = () => Math.hypot(g.ctm[2], g.ctm[3])

  const moveText = (x: number, y: number) => {
    tx = lineX += x
    ty = lineY += y
  }

  const showText = (glyphs: unknown) => {
    const font = g.font
    if (!font || !Array.isArray(glyphs) || g.fontSize === 0) return
    const fm = font.fontMatrix ?? [0.001, 0, 0, 0.001, 0, 0]
    const size = g.fontSize
    const hs = g.hScale * g.fontDirection
    let x = 0
    for (const gl of glyphs as unknown[]) {
      if (typeof gl === 'number') {
        x += (-gl * size) / 1000
        continue
      }
      const glyph = gl as { width?: number; isSpace?: boolean } | null
      if (!glyph) continue
      const spacing = (glyph.isSpace ? g.wordSpacing : 0) + g.charSpacing
      x += (glyph.width ?? 0) * fm[0]! * size + spacing * g.fontDirection
    }
    const m = mul(g.ctm, tm)
    const [ax, ay] = apply(m, tx, ty + g.rise)
    const [bx, by] = apply(m, tx + x * hs, ty + g.rise)
    tx += x * hs
    if (g.mode === 3 || g.mode === 7) return // 不可见（扫描件的文字层）
    // 只管横排
    if (Math.abs(ay - by) > 0.01 * Math.max(1, Math.abs(bx - ax))) return
    const [px0, base] = toPage(Math.min(ax, bx), ay)
    const [px1] = toPage(Math.max(ax, bx), ay)
    // 字号取竖直方向的缩放：合成斜体的倾斜（m[2]）不算进去
    out.paints.push({ x0: px0, x1: px1, baseline: base, size: size * Math.abs(m[3]), mode: g.mode, stroke: g.lineWidth * ctmScaleX(), fontId: g.fontId })
    markDrew()
  }

  const paintPath = (paintOp: number, data: ArrayLike<number> | undefined) => {
    const stroke = paintOp === OPS.stroke || paintOp === OPS.closeStroke
    const fill = paintOp === OPS.fill || paintOp === OPS.eoFill || paintOp === OPS.rawFillPath
    const both = paintOp === OPS.fillStroke || paintOp === OPS.eoFillStroke || paintOp === OPS.closeFillStroke || paintOp === OPS.closeEOFillStroke
    if (!stroke && !fill && !both) return
    if (!data) return
    markDrew()
    // 拆成子路径，每个子路径是一串点
    const subs: [number, number][][] = []
    let cur: [number, number][] = []
    let curved = false
    for (let i = 0; i < data.length; ) {
      const op = data[i++]
      if (op === 0) {
        if (cur.length) subs.push(cur)
        cur = [[data[i++]!, data[i++]!]]
      } else if (op === 1) cur.push([data[i++]!, data[i++]!])
      else if (op === 2) {
        curved = true
        i += 4
        cur.push([data[i++]!, data[i++]!])
      } else if (op === 3) {
        curved = true
        i += 2
        cur.push([data[i++]!, data[i++]!])
      } else if (op === 4) {
        if (cur.length) cur.push(cur[0]!)
      } else break
    }
    if (cur.length) subs.push(cur)
    const lw = g.lineWidth * ctmScaleY()
    // 矢量画的图：记下每个看得见的形状的外框（不是横线的），最后按远近并成图
    const visible = ((stroke || both) && !g.strokeWhite && lw > 0) || ((fill || both) && !g.fillWhite)
    if (visible) {
      const pts = subs.flat().map(([x, y]) => toPage(...apply(g.ctm, x, y)))
      if (pts.length >= 2) {
        const xs = pts.map((p) => p[0])
        const ys = pts.map((p) => p[1])
        shapes.push({ x0: Math.min(...xs), x1: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys), curved })
      }
    }
    if (curved) return
    for (const sub of subs) {
      const pts = sub.map(([x, y]) => toPage(...apply(g.ctm, x, y)))
      const xs = pts.map((p) => p[0])
      const ys = pts.map((p) => p[1])
      const x0 = Math.min(...xs)
      const x1 = Math.max(...xs)
      const y0 = Math.min(...ys)
      const y1 = Math.max(...ys)
      if ((stroke || both) && !g.strokeWhite && lw > 0) {
        // 描边：每一段水平的线段是一条线
        for (let k = 1; k < pts.length; k++) {
          const [ax, ay] = pts[k - 1]!
          const [bx, by] = pts[k]!
          if (Math.abs(ay - by) < 0.01 && Math.abs(bx - ax) >= RULE_MIN_LEN && lw <= RULE_MAX_THICK)
            out.rules.push({ x0: Math.min(ax, bx), x1: Math.max(ax, bx), top: ay - lw / 2, thickness: lw, how: 'stroke' })
        }
      }
      if ((fill || both) && !g.fillWhite) {
        // 填充：扁的轴对齐矩形是一条线
        const axisAligned = pts.every(([x, y]) => (Math.abs(x - x0) < 0.01 || Math.abs(x - x1) < 0.01) && (Math.abs(y - y0) < 0.01 || Math.abs(y - y1) < 0.01))
        if (axisAligned && y1 - y0 > 0 && y1 - y0 <= RULE_MAX_THICK && x1 - x0 >= RULE_MIN_LEN)
          out.rules.push({ x0, x1, top: y0, thickness: y1 - y0, how: 'fill' })
      }
    }
  }

  const unitSquare = (kind: ImageBox['kind']) => {
    const pts = [apply(g.ctm, 0, 0), apply(g.ctm, 1, 0), apply(g.ctm, 0, 1), apply(g.ctm, 1, 1)].map(([x, y]) => toPage(x, y))
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    out.images.push({ x0: Math.min(...xs), x1: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys), kind })
    markDrew()
  }

  const { fnArray, argsArray } = opList
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]
    const args = (argsArray[i] ?? []) as unknown[]
    switch (fn) {
      case OPS.save:
        stack.push({ ...g })
        break
      case OPS.restore:
        g = stack.pop() ?? g
        break
      case OPS.transform: {
        const m = asM(args)
        if (m) g.ctm = mul(g.ctm, m)
        break
      }
      case OPS.paintFormXObjectBegin: {
        stack.push({ ...g })
        const m = asM(args[0])
        if (m) g.ctm = mul(g.ctm, m)
        const bb = args[1] as ArrayLike<number> | null | undefined
        if (bb && bb.length >= 4) {
          const pts = [apply(g.ctm, bb[0]!, bb[1]!), apply(g.ctm, bb[2]!, bb[1]!), apply(g.ctm, bb[0]!, bb[3]!), apply(g.ctm, bb[2]!, bb[3]!)].map(([x, y]) => toPage(x, y))
          const xs = pts.map((p) => p[0])
          const ys = pts.map((p) => p[1])
          formStack.push({ x0: Math.min(...xs), x1: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys), drew: false })
        } else formStack.push({ x0: 0, x1: 0, top: 0, bottom: 0, drew: false })
        break
      }
      case OPS.paintFormXObjectEnd: {
        g = stack.pop() ?? g
        const f = formStack.pop()
        // 嵌套的表单只记最外层；整页大小的表单（有的软件把整页包成一个表单）不算图
        if (f && f.drew && !formStack.length) {
          const area = (f.x1 - f.x0) * (f.bottom - f.top)
          const pageArea = (view[2]! - view[0]!) * H
          if (area >= FORM_MIN_AREA && area < 0.8 * pageArea) out.images.push({ x0: f.x0, x1: f.x1, top: f.top, bottom: f.bottom, kind: 'form' })
        }
        break
      }
      case OPS.setLineWidth:
        g.lineWidth = Number(args[0]) || 0
        break
      case OPS.setGState:
        for (const kv of (args[0] ?? []) as [string, unknown][]) {
          if (kv[0] === 'LW') g.lineWidth = Number(kv[1]) || 0
          else if (kv[0] === 'Font') {
            const [id, size] = kv[1] as [string, number]
            g.fontId = id
            g.font = fontOf(id)
            g.fontDirection = size < 0 ? -1 : 1
            g.fontSize = Math.abs(size)
          }
        }
        break
      case OPS.setFillRGBColor:
        g.fillWhite = isWhite(args[0])
        break
      case OPS.setStrokeRGBColor:
        g.strokeWhite = isWhite(args[0])
        break
      case OPS.setFillTransparent:
        g.fillWhite = true
        break
      case OPS.setStrokeTransparent:
        g.strokeWhite = true
        break
      case OPS.beginText:
        tm = ID
        tx = ty = lineX = lineY = 0
        break
      case OPS.setFont: {
        const id = String(args[0])
        const size = Number(args[1])
        g.fontId = id
        g.font = fontOf(id)
        g.fontDirection = size < 0 ? -1 : 1
        g.fontSize = Math.abs(size)
        break
      }
      case OPS.setCharSpacing:
        g.charSpacing = Number(args[0]) || 0
        break
      case OPS.setWordSpacing:
        g.wordSpacing = Number(args[0]) || 0
        break
      case OPS.setHScale:
        g.hScale = (Number(args[0]) || 100) / 100
        break
      case OPS.setLeading:
        g.leading = -(Number(args[0]) || 0)
        break
      case OPS.setTextRise:
        g.rise = Number(args[0]) || 0
        break
      case OPS.setTextRenderingMode:
        g.mode = Number(args[0]) || 0
        break
      case OPS.moveText:
        moveText(Number(args[0]), Number(args[1]))
        break
      case OPS.setLeadingMoveText:
        g.leading = Number(args[1])
        moveText(Number(args[0]), Number(args[1]))
        break
      case OPS.setTextMatrix: {
        const m = asM(args.length >= 6 ? args : args[0])
        if (m) tm = m
        tx = ty = lineX = lineY = 0
        break
      }
      case OPS.nextLine:
        moveText(0, g.leading)
        break
      case OPS.showText:
      case OPS.showSpacedText:
        showText(args[0])
        break
      case OPS.nextLineShowText:
        moveText(0, g.leading)
        showText(args[0])
        break
      case OPS.nextLineSetSpacingShowText:
        g.wordSpacing = Number(args[0]) || 0
        g.charSpacing = Number(args[1]) || 0
        moveText(0, g.leading)
        showText(args[2])
        break
      case OPS.constructPath: {
        const data = (args[1] as unknown[] | undefined)?.[0] as ArrayLike<number> | undefined
        paintPath(Number(args[0]), data)
        break
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintSolidColorImageMask:
        unitSquare('image')
        break
    }
  }
  out.images.push(...vectorFigures(shapes, out, view))
  return out
}

/** 一个看得见的形状（描边或填充的路径）的外框。 */
interface Shape {
  x0: number
  x1: number
  top: number
  bottom: number
  curved: boolean
}

/** 矢量画的图最少多大（pt²）、由几个形状组成；挨得多近的形状算同一张图（pt）。 */
const VECTOR_MIN_AREA = 2000
const VECTOR_MIN_SHAPES = 3
const VECTOR_JOIN = 6

/**
 * 把一页上的形状按远近并成矢量画的图：外框相距不到 VECTOR_JOIN 的并在一起。
 * 只算横线的（扁的、细的）不进来；整页大小的底色、已经在位图或表单对象里的不算；
 * 由不到 VECTOR_MIN_SHAPES 个形状组成、又没有曲线的不算（多半是底纹、方框）。
 * 是不是真的图，由认块时看附近有没有图名再定（kind: 'vector'）。
 */
function vectorFigures(shapes: readonly Shape[], out: PageGraphics, view: readonly number[]): ImageBox[] {
  const pageArea = (view[2]! - view[0]!) * (view[3]! - view[1]!)
  const isRule = (s: Shape) => s.bottom - s.top <= RULE_MAX_THICK && !s.curved
  const within = (s: Shape, b: { x0: number; x1: number; top: number; bottom: number }) => s.x0 >= b.x0 - 1 && s.x1 <= b.x1 + 1 && s.top >= b.top - 1 && s.bottom <= b.bottom + 1
  const cand = shapes.filter((s) => (s.x1 - s.x0) * (s.bottom - s.top) < 0.8 * pageArea && !(isRule(s) && s.x1 - s.x0 >= RULE_MIN_LEN) && !out.images.some((im) => within(s, im)))
  // 竖线、短横线这类细形状也参与并图（坐标轴、刻度），但单独成不了图。
  // 相距不到 VECTOR_JOIN 的两个形状连在一起，连通的一簇是一张图（并查集，按上沿扫一遍）
  const parent = cand.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
  const order = cand.map((_, i) => i).sort((a, b) => cand[a]!.top - cand[b]!.top)
  let active: number[] = []
  for (const i of order) {
    const s = cand[i]!
    active = active.filter((j) => cand[j]!.bottom + VECTOR_JOIN >= s.top)
    for (const j of active) {
      const o = cand[j]!
      if (s.x0 - VECTOR_JOIN <= o.x1 && o.x0 - VECTOR_JOIN <= s.x1) parent[find(i)] = find(j)
    }
    active.push(i)
  }
  const byRoot = new Map<number, { x0: number; x1: number; top: number; bottom: number; n: number; curved: boolean }>()
  cand.forEach((s, i) => {
    const r = find(i)
    const g = byRoot.get(r)
    if (!g) byRoot.set(r, { x0: s.x0, x1: s.x1, top: s.top, bottom: s.bottom, n: 1, curved: s.curved })
    else {
      g.x0 = Math.min(g.x0, s.x0)
      g.x1 = Math.max(g.x1, s.x1)
      g.top = Math.min(g.top, s.top)
      g.bottom = Math.max(g.bottom, s.bottom)
      g.n++
      g.curved ||= s.curved
    }
  })
  return [...byRoot.values()]
    .filter((g) => (g.x1 - g.x0) * (g.bottom - g.top) >= VECTOR_MIN_AREA && (g.n >= VECTOR_MIN_SHAPES || g.curved))
    .map(({ x0, x1, top, bottom }) => ({ x0, x1, top, bottom, kind: 'vector' as const }))
}
