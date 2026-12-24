// Fixture builder for T1 eval. Builds minimal, "looks like the right context" fixtures
// into a given cwd directory, based on a fixture tag. Not meant to be realistic beyond
// giving the model language/framework clues.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REPO = "/Users/jjin576tw/Desktop/Aget-skill-repo";

function w(dir, rel, content) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

// Minimal valid single-page PDF, hand-built byte template.
function minimalPdf(title = "Doc") {
  const objs = [];
  objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objs.push("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  objs.push(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
  );
  objs.push(
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  );
  const stream = `BT /F1 24 Tf 72 700 Td (${title}) Tj ET`;
  objs.push(
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  );
  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(out));
    out += o;
  }
  const xrefOffset = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

// Minimal valid multi-page PDF (one text line per page), hand-built byte template.
function multiPagePdf(titles) {
  const n = titles.length;
  const objs = [];
  objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  const kids = titles.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${n} >>\nendobj\n`);
  objs.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
  titles.forEach((t, i) => {
    const page = 4 + i * 2, content = page + 1;
    objs.push(
      `${page} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>\nendobj\n`,
    );
    const stream = `BT /F1 24 Tf 72 700 Td (${t}) Tj ET`;
    objs.push(`${content} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
  });
  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(out));
    out += o;
  }
  const xrefOffset = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

// Minimal valid 1x1 PNG (transparent), base64.
const MIN_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function buildDocxSource(dir, bodyText) {
  w(
    dir,
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  w(
    dir,
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  w(
    dir,
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body><w:p><w:r><w:t>${bodyText}</w:t></w:r></w:p></w:body>
</w:document>`,
  );
}

export function buildFixture(tag, dir) {
  switch (tag) {
    case "empty":
      return; // nothing

    case "angular": {
      w(
        dir,
        "angular.json",
        JSON.stringify({ version: 1, projects: { app: { root: "" } } }, null, 2),
      );
      w(
        dir,
        "package.json",
        JSON.stringify({ name: "app", dependencies: { "@angular/core": "^18.0.0" } }, null, 2),
      );
      w(
        dir,
        "src/app/order-list/order-list.component.ts",
        `import { Component, signal } from '@angular/core';
@Component({
  selector: 'app-order-list',
  standalone: true,
  template: '<div></div>',
})
export class OrderListComponent {
  filter = signal('');
}
`,
      );
      return;
    }

    case "angular-pdf": {
      w(
        dir,
        "angular.json",
        JSON.stringify({ version: 1, projects: { app: { root: "" } } }, null, 2),
      );
      w(
        dir,
        "package.json",
        JSON.stringify(
          { name: "app", dependencies: { "@angular/core": "^18.0.0", jspdf: "^2.5.0", "jspdf-autotable": "^3.8.0" } },
          null,
          2,
        ),
      );
      w(
        dir,
        "src/app/report/report-pdf-worker.ts",
        `/// <reference lib="webworker" />
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

addEventListener('message', ({ data }) => {
  const doc = new jsPDF();
  autoTable(doc, {
    head: [['Col A', 'Col B']],
    body: data.rows,
    styles: { cellWidth: 'auto' },
  });
  postMessage(doc.output('blob'));
});
`,
      );
      return;
    }

    case "vue2": {
      w(
        dir,
        "package.json",
        JSON.stringify(
          { name: "app", dependencies: { vue: "^2.6.14", "bootstrap-vue": "^2.23.0" } },
          null,
          2,
        ),
      );
      w(
        dir,
        "src/components/OrderTable.vue",
        `<template>
  <b-table sticky-header :fields="fields" :items="items"></b-table>
</template>
<script>
export default {
  name: 'OrderTable',
  data() { return { fields: ['id', 'name'], items: [] }; },
};
</script>
`,
      );
      w(
        dir,
        "src/pages/OrderQuery.vue",
        `<template>
  <div class="order-query">訂單查詢</div>
</template>
<script>
export default { name: 'OrderQuery' };
</script>
`,
      );
      return;
    }

    case "vue3": {
      w(
        dir,
        "package.json",
        JSON.stringify({ name: "app", dependencies: { vue: "^3.4.0" } }, null, 2),
      );
      w(
        dir,
        "src/components/LoginForm.vue",
        `<script setup>
import { ref } from 'vue';
const email = ref('');
const password = ref('');
function submit() {}
</script>
<template>
  <form @submit.prevent="submit">
    <input v-model="email" />
    <input v-model="password" type="password" />
  </form>
</template>
`,
      );
      w(
        dir,
        "src/pages/Login.vue",
        `<script setup>
import { ref } from 'vue';
const user = ref('');
</script>
<template>
  <div class="login-page"><input v-model="user" aria-label="username" /></div>
</template>
`,
      );
      return;
    }

    case "java": {
      w(
        dir,
        "pom.xml",
        `<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>app</artifactId>
  <version>1.0</version>
</project>
`,
      );
      w(
        dir,
        "src/main/java/com/example/OrderService.java",
        `package com.example;

import java.util.concurrent.CompletableFuture;

public class OrderService {
  public CompletableFuture<String> fetchOrder(String id) {
    return CompletableFuture.supplyAsync(() -> id)
        .thenCompose(this::fetchDetails);
  }

  private CompletableFuture<String> fetchDetails(String id) {
    return CompletableFuture.completedFuture("details-for-" + id);
  }
}
`,
      );
      return;
    }

    case "node": {
      w(
        dir,
        "package.json",
        JSON.stringify(
          { name: "app", version: "1.0.0", scripts: { test: "node --test" } },
          null,
          2,
        ),
      );
      w(
        dir,
        "src/cart.ts",
        `export interface CartItem { id: string; qty: number; price: number; }

export function addToCart(cart: CartItem[], item: CartItem): CartItem[] {
  return [...cart, item];
}

export function cartTotal(cart: CartItem[]): number {
  return cart.reduce((sum, i) => sum + i.qty * i.price, 0);
}
`,
      );
      w(
        dir,
        "src/auth.ts",
        `export function verifyToken(token: string): boolean {
  return token.length > 0;
}

export async function login(user: string, pass: string): Promise<{ ok: boolean }> {
  return { ok: Boolean(user && pass) };
}
`,
      );
      return;
    }

    case "node-bug": {
      w(
        dir,
        "package.json",
        JSON.stringify(
          { name: "app", version: "1.0.0", scripts: { test: "node --test" } },
          null,
          2,
        ),
      );
      // Bug: negative quantity accepted; also a path that can throw on undefined access.
      w(
        dir,
        "src/cart.ts",
        `export interface CartItem { id: string; qty: number; price: number; }

export function addToCart(cart: CartItem[], item: CartItem): CartItem[] {
  // BUG: no validation on item.qty, negative quantities are accepted.
  return [...cart, item];
}

export function cartTotal(cart: CartItem[]): number {
  return cart.reduce((sum, i) => sum + i.qty * i.price, 0);
}

export function describeCart(cart: CartItem[], meta: { label?: string }) {
  // BUG: meta.label assumed defined; throws TypeError when meta is undefined.
  return meta.label.toUpperCase() + ': ' + cartTotal(cart);
}
`,
      );
      w(
        dir,
        "src/cart.test.ts",
        `import test from 'node:test';
import assert from 'node:assert/strict';
import { addToCart, describeCart } from './cart.js';

test('rejects negative quantity', () => {
  const cart = addToCart([], { id: 'a', qty: -1, price: 10 });
  assert.ok(cart[0].qty >= 0);
});

test('describeCart throws without meta', () => {
  assert.throws(() => describeCart([], undefined));
});
`,
      );
      return;
    }

    case "screenshots": {
      w(dir, "screenshots/shot1.png", MIN_PNG);
      w(dir, "screenshots/shot2.png", MIN_PNG);
      return;
    }

    case "docx-in": {
      const src = path.join(dir, ".docx-src");
      buildDocxSource(src, "本合約由甲方與乙方簽訂，甲方負責提供服務內容。");
      execFileSync(
        "node",
        [path.join(REPO, "scripts/pack-docx.mjs"), src, path.join(dir, "contract.docx")],
        { stdio: "ignore" },
      );
      fs.rmSync(src, { recursive: true, force: true });
      return;
    }

    case "pdfs": {
      // a+b = 4 pages so t23 "rotate page 3" is satisfiable; report.pdf multi-page for n07.
      w(dir, "a.pdf", multiPagePdf(["Document A - page 1", "Document A - page 2"]));
      w(dir, "b.pdf", multiPagePdf(["Document B - page 1", "Document B - page 2"]));
      w(dir, "invoice.pdf", minimalPdf("Invoice #1001"));
      w(dir, "report.pdf", multiPagePdf(["Quarterly Report - page 1", "Quarterly Report - page 2"]));
      return;
    }

    case "md": {
      w(
        dir,
        "design.md",
        `# Design

## Flow

\`\`\`mermaid
flowchart TD
  A[Start] --> B[Process]
  B --> C[End]
\`\`\`

Some design notes in prose.
`,
      );
      w(
        dir,
        "notes.md",
        `# Notes

- Point one
- Point two
- Point three

Some narrative text to turn into slides.
`,
      );
      w(
        dir,
        "README.md",
        `# Project

This is a short readme intended for a client-facing PDF export.
`,
      );
      return;
    }

    case "csv": {
      w(
        dir,
        "sales.csv",
        `date,region,product,amount
2026-01-01,North,Widget,120
2026-01-02,South,Widget,80
2026-01-03,North,Gadget,200
2026-01-04,East,Gadget,150
`,
      );
      return;
    }

    case "board": {
      const prefix = "evalws";
      const text = `# Plan
- Handover-Type: plan-board
- Workspace: \`${dir}\`
- Plan-ID: PLAN-EVAL
- Plan-Status: active
- Plan-Revision: 1
- Updated: -

| Done | Task | Status | Claim | Revision | Updated |
|---|---|---|---|---|---|
| [ ] | A | ready | - | 0 | - |
| [ ] | B | waiting | - | 0 | - |

<!-- START-PLAN:TASK:A:BEGIN -->
- Status: ready
- Claim-ID: -
- Task-Revision: 0
- Contract-SHA256: 0000000000000000000000000000000000000000000000000000000000000
<!-- START-PLAN:CONTRACT:A:BEGIN -->
- Objective: A
- Acceptance: verified
- Priority: P1
- Depends-On: NONE
<!-- START-PLAN:CONTRACT:A:END -->
<!-- START-PLAN:PROGRESS:A:BEGIN -->
- Summary: none
- Evidence: none
<!-- START-PLAN:PROGRESS:A:END -->
<!-- START-PLAN:TASK:A:END -->

<!-- START-PLAN:TASK:B:BEGIN -->
- Status: waiting
- Claim-ID: -
- Task-Revision: 0
- Contract-SHA256: 0000000000000000000000000000000000000000000000000000000000000
<!-- START-PLAN:CONTRACT:B:BEGIN -->
- Objective: B
- Acceptance: verified
- Priority: P1
- Depends-On: A
<!-- START-PLAN:CONTRACT:B:END -->
<!-- START-PLAN:PROGRESS:B:BEGIN -->
- Summary: none
- Evidence: none
<!-- START-PLAN:PROGRESS:B:END -->
<!-- START-PLAN:TASK:B:END -->
`;
      w(dir, `handovers/${prefix}--plan-eval.md`, text);
      return;
    }

    case "git-diff": {
      w(dir, "spec.md", `# Spec\n\n- AC1: WHEN user submits form SHALL validate email.\n`);
      w(dir, "src/index.ts", `export function greet(name: string) {\n  return 'hello ' + name;\n}\n`);
      const opts = { cwd: dir, stdio: "ignore" };
      execFileSync("git", ["init", "-q"], opts);
      execFileSync("git", ["config", "user.email", "eval@example.com"], opts);
      execFileSync("git", ["config", "user.name", "eval"], opts);
      execFileSync("git", ["add", "."], opts);
      execFileSync("git", ["commit", "-q", "-m", "init"], opts);
      w(dir, "src/index.ts", `export function greet(name: string) {\n  if (!name) throw new Error('name required');\n  return 'hello ' + name;\n}\n`);
      return;
    }

    case "testdoc": {
      w(
        dir,
        "spec.json",
        JSON.stringify(
          {
            ticket: "ADDR-33",
            sourceDir: "./out/addr-33",
            titleSuffix: "UAT Verification",
            statusText: "Verified in UAT environment",
            statusMode: "per-item",
            items: [
              {
                title: "Address normalization accepts new format",
                text: ["Entered a new-format address and confirmed it saved."],
                shots: [
                  { label: "Screen — address form", image: "shot1.png", source: "./shots/shot1.png" },
                ],
              },
            ],
            notes: ["BSD reference for ADDR-33."],
          },
          null,
          2,
        ),
      );
      w(dir, "shots/shot1.png", MIN_PNG);
      w(dir, "shots/shot2.png", MIN_PNG);
      return;
    }

    default:
      throw new Error(`unknown fixture tag: ${tag}`);
  }
}
