import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { attachmentMime } from '../packages/contracts/file-type.ts';
import { listProjectFiles, readProjectFile } from '../apps/server/files.ts';
import { buildServer } from '../apps/server/index.ts';

test('attachmentMime 识别 PDF 魔数并保持通用二进制默认类型', () => {
  assert.equal(
    attachmentMime(Buffer.from('%PDF-1.7\n1 0 obj\n')),
    'application/pdf',
  );
  assert.equal(
    attachmentMime(Buffer.from('plain text')),
    'application/octet-stream',
  );
});

test('listProjectFiles 与 readProjectFile 严格限制敏感路径、穿越、符号链接与体积', (t) => {
  const outer = mkdtempSync(join(tmpdir(), 'roundtable-files-outer-'));
  const project = join(outer, 'project');
  const outsideFile = join(outer, 'secret.txt');
  t.after(() => rmSync(outer, { recursive: true, force: true }));

  mkdirSync(join(project, 'docs'), { recursive: true });
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(join(project, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(outsideFile, 'outside secret');

  writeFileSync(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(project, 'node_modules', 'pkg', 'index.js'), 'x');
  writeFileSync(join(project, '.env'), 'SECRET=1');
  writeFileSync(join(project, 'id_rsa'), 'private');
  writeFileSync(join(project, 'cert.pem'), 'pem');
  writeFileSync(join(project, 'docs', 'guide.md'), '# Title\n\nBody\n');
  writeFileSync(join(project, 'app.ts'), 'export const x = 1;\n');
  writeFileSync(
    join(project, 'logo.png'),
    Buffer.from('89504e470d0a1a0a0000', 'hex'),
  );
  writeFileSync(join(project, 'spec.pdf'), Buffer.from('%PDF-1.7\n'));
  writeFileSync(join(project, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
  writeFileSync(join(project, 'huge.txt'), 'a'.repeat(520 * 1024));
  writeFileSync(join(project, 'nul.txt'), Buffer.from([0x41, 0x00, 0x42]));
  symlinkSync(outsideFile, join(project, 'escape.txt'));

  const rootList = listProjectFiles(project);
  assert.equal(rootList.dir, '');
  assert.deepEqual(
    rootList.entries.map((e) => e.name),
    [
      'docs',
      'app.ts',
      'bin.dat',
      'huge.txt',
      'logo.png',
      'nul.txt',
      'spec.pdf',
    ],
  );
  assert.equal(rootList.entries[0].kind, 'dir');
  assert.equal(
    rootList.entries.find((e) => e.name === 'bin.dat')?.previewable,
    null,
  );
  assert.equal(
    rootList.entries.find((e) => e.name === 'spec.pdf')?.previewable,
    'pdf',
  );

  const docsList = listProjectFiles(project, 'docs');
  assert.equal(docsList.dir, 'docs');
  assert.equal(docsList.entries[0].path, 'docs/guide.md');
  assert.equal(docsList.entries[0].previewable, 'markdown');

  const md = readProjectFile(project, 'docs/guide.md');
  assert.equal(md.kind, 'markdown');
  assert.equal('content' in md && md.content, '# Title\n\nBody\n');

  const code = readProjectFile(project, 'app.ts');
  assert.equal(code.kind, 'code');
  assert.equal('language' in code && code.language, 'ts');

  const img = readProjectFile(project, 'logo.png');
  assert.equal(img.kind, 'image');

  const pdf = readProjectFile(project, 'spec.pdf');
  assert.equal(pdf.kind, 'pdf');

  assert.throws(() => readProjectFile(project, '../secret.txt'), {
    statusCode: 400,
  });
  assert.throws(() => readProjectFile(project, '/etc/passwd'), {
    statusCode: 400,
  });
  assert.throws(() => readProjectFile(project, '.env'), { statusCode: 403 });
  assert.throws(() => readProjectFile(project, '.git/HEAD'), {
    statusCode: 403,
  });
  assert.throws(() => readProjectFile(project, 'escape.txt'), {
    statusCode: 403,
  });
  assert.throws(() => readProjectFile(project, 'bin.dat'), {
    statusCode: 415,
  });
  assert.throws(() => readProjectFile(project, 'nul.txt'), {
    statusCode: 415,
  });
  assert.throws(() => readProjectFile(project, 'huge.txt'), {
    statusCode: 413,
  });
});

test('HTTP 文件浏览与 PDF ?inline=1 受控内联预览和权限校验', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'roundtable-preview-http-'));
  const project = join(root, 'repo');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'README.md'), '# Hello\n');
  writeFileSync(join(project, 'doc.pdf'), Buffer.from('%PDF-1.7\n'));

  const srv = await buildServer({
    dataDir: join(root, 'data'),
    autoRun: false,
  });
  t.after(async () => {
    await srv.app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const ownerHeaders = {
    host: '127.0.0.1',
    cookie: 'chatroom_session=' + srv.store.token('owner'),
  };
  await srv.app.inject({
    method: 'PUT',
    url: '/api/rooms/general/folder',
    headers: ownerHeaders,
    payload: { path: project },
  });

  // Unauthenticated blocked
  assert.equal(
    (await srv.app.inject({ url: '/api/rooms/general/files' })).statusCode,
    401,
  );

  // Non-member blocked
  srv.store.exec("INSERT INTO users VALUES('outsider','Outsider')");
  assert.equal(
    (
      await srv.app.inject({
        url: '/api/rooms/general/files',
        headers: {
          host: '127.0.0.1',
          cookie: 'chatroom_session=' + srv.store.token('outsider'),
        },
      })
    ).statusCode,
    403,
  );

  const filesRes = await srv.app.inject({
    url: '/api/rooms/general/files',
    headers: ownerHeaders,
  });
  assert.equal(filesRes.statusCode, 200);
  const filesJson = filesRes.json();
  assert.equal(filesJson.available, true);
  assert.ok(!JSON.stringify(filesJson).includes(root));

  const mdRes = await srv.app.inject({
    url: '/api/rooms/general/file?path=README.md',
    headers: ownerHeaders,
  });
  assert.equal(mdRes.statusCode, 200);
  assert.equal(mdRes.json().kind, 'markdown');
  assert.equal(mdRes.json().content, '# Hello\n');

  const pdfMeta = await srv.app.inject({
    url: '/api/rooms/general/file?path=doc.pdf',
    headers: ownerHeaders,
  });
  assert.equal(pdfMeta.statusCode, 200);
  assert.equal(pdfMeta.json().kind, 'pdf');

  const pdfRaw = await srv.app.inject({
    url: pdfMeta.json().rawUrl,
    headers: ownerHeaders,
  });
  assert.equal(pdfRaw.statusCode, 200);
  assert.equal(pdfRaw.headers['content-type'], 'application/pdf');
  assert.match(pdfRaw.headers['content-disposition'] as string, /^inline/);
  assert.match(
    pdfRaw.headers['content-security-policy'] as string,
    /frame-ancestors 'self'/,
  );

  // Attachment PDF inline only with ?inline=1; non-PDF stays attachment even with ?inline=1
  const attRes = await srv.app.inject({
    method: 'POST',
    url: '/api/rooms/general/dispatches',
    headers: ownerHeaders,
    payload: {
      text: 'files',
      key: 'att-inline',
      attachments: [
        {
          name: 'report.pdf',
          data: Buffer.from('%PDF-1.7\n').toString('base64'),
        },
        {
          name: 'note.txt',
          data: Buffer.from('hello').toString('base64'),
        },
      ],
    },
  });
  assert.equal(attRes.statusCode, 200);
  const attEvent = srv.store
    .events('owner', 'general', 0)
    .find((e) => e.payload.attachments);
  const [pdfAtt, txtAtt] = attEvent.payload.attachments;
  assert.equal(pdfAtt.mime, 'application/pdf');

  const pdfAttDefault = await srv.app.inject({
    url: `/api/rooms/general/attachments/${pdfAtt.id}`,
    headers: ownerHeaders,
  });
  assert.match(
    pdfAttDefault.headers['content-disposition'] as string,
    /^attachment/,
  );
  assert.match(
    pdfAttDefault.headers['content-security-policy'] as string,
    /sandbox/,
  );

  const pdfAttInline = await srv.app.inject({
    url: `/api/rooms/general/attachments/${pdfAtt.id}?inline=1`,
    headers: ownerHeaders,
  });
  assert.match(
    pdfAttInline.headers['content-disposition'] as string,
    /^inline/,
  );
  assert.match(
    pdfAttInline.headers['content-security-policy'] as string,
    /frame-ancestors 'self'/,
  );

  const txtAttInline = await srv.app.inject({
    url: `/api/rooms/general/attachments/${txtAtt.id}?inline=1`,
    headers: ownerHeaders,
  });
  assert.match(
    txtAttInline.headers['content-disposition'] as string,
    /^attachment/,
  );
  assert.match(
    txtAttInline.headers['content-security-policy'] as string,
    /sandbox/,
  );
});
