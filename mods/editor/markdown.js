// Markdown block parser + GitHub-style native GPUI renderer.
// Adapted from werlang/herdr-file-editor (MIT/Apache-compatible community mod) for crisp long-doc reading.

import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";

const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])( +)(.*)$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const HEADING_SIZE = { 1: 28, 2: 22, 3: 18, 4: 15.5, 5: 14, 6: 13.5 };
const BODY_SIZE = 14.5;
const BODY_LINE = "23px";

function indentOf(line) {
  let n = 0;
  for (const ch of line) {
    if (ch === " ") n++;
    else if (ch === "\t") n += 4;
    else break;
  }
  return n;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function startsBlock(line) {
  return (
    FENCE_OPEN.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    (LIST_ITEM.test(line) && line.trim() !== "")
  );
}

export function parseMarkdownBlocks(text) {
  const source = typeof text === "string" ? text : "";
  return parseBlocks(source.replace(/\r\n?/g, "\n").split("\n"));
}

function parseBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const marker = fence[1];
      const closer = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`);
      const body = [];
      i++;
      while (i < lines.length && !closer.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({ type: "code", lang: fence[2] || "", text: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] || "" });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        inner.push(lines[i].replace(/^ {0,3}> ?/, ""));
        i++;
      }
      blocks.push({ type: "quote", blocks: parseBlocks(inner) });
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_DELIMITER.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const align = splitRow(lines[i + 1]).map((cell) =>
        cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : "left"
      );
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", align, header, rows });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item && indentOf(line) < 4) {
      const indent = indentOf(line);
      const ordered = /\d/.test(item[2][0]);
      const list = { type: "list", ordered, start: ordered ? Number.parseInt(item[2], 10) : 1, items: [] };
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (!m || indentOf(lines[i]) !== indent || /\d/.test(m[2][0]) !== ordered) break;
        const contentIndent = m[1].length + m[2].length + m[3].length;
        const body = [m[4]];
        i++;
        while (i < lines.length) {
          const next = lines[i];
          if (next.trim() === "") {
            let j = i + 1;
            while (j < lines.length && lines[j].trim() === "") j++;
            if (j < lines.length && indentOf(lines[j]) > indent) {
              body.push("");
              i++;
              continue;
            }
            break;
          }
          if (indentOf(next) <= indent) break;
          body.push(next.slice(Math.min(indentOf(next), contentIndent)));
          i++;
        }
        const task = /^\[([ xX])\]\s+(.*)$/.exec(body[0]);
        if (task) body[0] = task[2];
        list.items.push({ checked: task ? task[1].toLowerCase() === "x" : null, blocks: parseBlocks(body) });
      }
      blocks.push(list);
      continue;
    }

    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !startsBlock(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: "paragraph", text: para.join(" ") });
  }
  return blocks;
}

function renderInline(text, ctx, path, size, color, fill = true) {
  const wrap = div().min_w(0).text_size(size).line_height(BODY_LINE).text_color(color).when(fill, (e) => e.w_full());
  if (!text || text.trim() === "") return wrap;
  return wrap.child(TextView.markdown(path, text).raw_html(false).selectable(true));
}

function renderHeading(block, ctx, path) {
  const size = HEADING_SIZE[block.level] ?? HEADING_SIZE[6];
  const el = div()
    .w_full()
    .min_w(0)
    .mt(block.level <= 2 ? 10 : 6)
    .font_semibold()
    .text_size(size)
    .line_height(`${Math.round(size * 1.3)}px`)
    .text_color(block.level === 6 ? ctx.t.muted : ctx.t.foreground)
    .when(block.level <= 2, (e) => e.border_b(1).border_color(ctx.t.border).pb(6));
  return el.child(TextView.markdown(path, block.text || " ").raw_html(false).selectable(true));
}

function renderCode(block, ctx) {
  const lines = (block.text ?? "").split("\n");
  return v_flex()
    .w_full()
    .rounded(6)
    .border_1()
    .border_color(ctx.t.border)
    .bg(ctx.t.raised)
    .overflow_hidden()
    .when(Boolean(block.lang), (el) =>
      el.child(
        div()
          .w_full()
          .px(12)
          .py(4)
          .border_b(1)
          .border_color(ctx.t.border)
          .bg(ctx.t.chrome)
          .text_size(11)
          .text_color(ctx.t.dim)
          .child(block.lang)
      )
    )
    .child(
      div()
        .w_full()
        .px(14)
        .py(11)
        .overflow_x_scroll()
        .child(
          v_flex()
            .font_family(ctx.codeFont || "monospace")
            .text_size(13)
            .line_height("20px")
            .text_color(ctx.t.foreground)
            .children(lines.map((line) => div().whitespace_nowrap().child(line === "" ? " " : line)))
        )
    );
}

function renderBlocks(blocks, ctx, path, gap) {
  return v_flex()
    .w_full()
    .gap(gap)
    .children(blocks.map((b, idx) => renderBlock(b, ctx, `${path}.${idx}`)));
}

function renderQuote(block, ctx, path) {
  return h_flex()
    .w_full()
    .gap(12)
    .pl(2)
    .child(div().w(3).h_full().flex_none().rounded(2).bg(ctx.t.accent))
    .child(div().flex_1().min_w(0).text_color(ctx.t.muted).child(renderBlocks(block.blocks, ctx, path, 10)));
}

function renderMarker(list, item, index, ctx) {
  if (item.checked !== null) {
    const box = div().w(14).h(14).mt(4).flex_none().rounded(3).border_1().border_color(ctx.t.border);
    return item.checked
      ? box
          .bg(ctx.t.accent)
          .border_color(ctx.t.accent)
          .flex()
          .items_center()
          .justify_center()
          .child(div().text_size(10).text_color(ctx.t.background).child("✓"))
      : box;
  }
  const label = list.ordered ? `${list.start + index}.` : "•";
  return div()
    .w(list.ordered ? 24 : 12)
    .flex_none()
    .text_size(BODY_SIZE)
    .line_height(BODY_LINE)
    .text_color(ctx.t.muted)
    .child(label);
}

function renderList(block, ctx, path) {
  return v_flex()
    .w_full()
    .gap(4)
    .pl(6)
    .children(
      block.items.map((item, idx) =>
        h_flex()
          .w_full()
          .items_start()
          .gap(8)
          .child(renderMarker(block, item, idx, ctx))
          .child(div().flex_1().min_w(0).child(renderBlocks(item.blocks, ctx, `${path}.${idx}`, 6)))
      )
    );
}

function renderTable(block, ctx, path) {
  const columns = Math.max(1, block.header.length);
  const renderRow = (cells, rowIndex, isHeader) => {
    const rowPath = `${path}.r${rowIndex}`;
    return h_flex()
      .w_full()
      .when(isHeader, (e) => e.bg(ctx.t.raised))
      .when(!isHeader, (e) => e.border_t(1).border_color(ctx.t.border))
      .children(
        Array.from({ length: columns }, (_, c) => {
          const align = block.align[c] || "left";
          const content = cells[c] ?? "";
          return div()
            .flex_1()
            .min_w(0)
            .px(11)
            .py(6)
            .when(c < columns - 1, (e) => e.border_r(1).border_color(ctx.t.border))
            .child(
              h_flex()
                .w_full()
                .when(align === "right", (e) => e.justify_end())
                .when(align === "center", (e) => e.justify_center())
                .child(
                  renderInline(content, ctx, `${rowPath}.c${c}`, 13.5, ctx.t.foreground, false).when(
                    isHeader,
                    (e) => e.font_semibold()
                  )
                )
            );
        })
      );
  };

  return div()
    .w_full()
    .overflow_x_scroll()
    .child(
      v_flex()
        .min_w(320)
        .border_1()
        .border_color(ctx.t.border)
        .rounded(6)
        .overflow_hidden()
        .child(renderRow(block.header, 0, true))
        .children(block.rows.map((cells, r) => renderRow(cells, r + 1, false)))
    );
}

function renderBlock(block, ctx, path) {
  switch (block.type) {
    case "heading":
      return renderHeading(block, ctx, path);
    case "paragraph":
      return renderInline(block.text, ctx, path, BODY_SIZE, ctx.t.foreground);
    case "code":
      return renderCode(block, ctx);
    case "quote":
      return renderQuote(block, ctx, path);
    case "list":
      return renderList(block, ctx, path);
    case "table":
      return renderTable(block, ctx, path);
    case "hr":
      return div().w_full().h(1).my(6).bg(ctx.t.border);
    default:
      return div();
  }
}

export function renderMarkdownDocument(blocks, ctx) {
  const shown = blocks.length > 500 ? blocks.slice(0, 500) : blocks;
  return v_flex()
    .w_full()
    .max_w(880)
    .gap(12)
    .children(shown.map((b, idx) => renderBlock(b, ctx, `${ctx.idPrefix}.${idx}`)))
    .when(blocks.length > 500, (el) =>
      el.child(
        div()
          .mt(8)
          .p(10)
          .rounded(6)
          .bg(ctx.t.raised)
          .text_size(12)
          .text_color(ctx.t.dim)
          .child(`Preview capped at first 500 blocks (${blocks.length} total). Switch to Code to view the full source.`)
      )
    );
}
