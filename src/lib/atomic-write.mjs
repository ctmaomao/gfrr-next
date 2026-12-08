// 原子写入：先写同目录临时文件并落盘，再改名覆盖。
// 中途失败时目标文件保持上一版，不会留下写了一半的数据。
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';

export function writeFileAtomic(path, content) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
  let fd = null;
  try {
    fd = openSync(temp, 'wx');
    writeSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(temp, path);
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch { /* 已关闭 */ } }
    rmSync(temp, { force: true });
    throw error;
  }
}

export function writeJsonAtomic(path, value) {
  writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}
