'use strict';

const fs = require('node:fs');
const path = require('node:path');

class DshSkills {
  constructor({ harnessDirectory, dataDirectory }) {
    this.root = path.join(harnessDirectory, 'work-skills');
    this.yamlPath = path.join(harnessDirectory, 'node_modules', 'js-yaml');
    this.filePath = path.join(dataDirectory, 'skills.json');
  }

  readSettings() {
    if (!fs.existsSync(this.filePath)) return { disabled: [], imported: [] };
    return JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
  }

  describe(directory) {
    const file = path.join(directory, 'SKILL.md');
    if (!fs.statSync(file).isFile() || fs.statSync(file).size > 512 * 1024) throw new Error('无效的 SKILL.md。');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!frontmatter) throw new Error('缺少技能说明。');
    const yaml = require(this.yamlPath);
    const fields = yaml.load(frontmatter[1], { schema: yaml.JSON_SCHEMA });
    if (typeof fields?.name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fields.name) || fields.name.length > 64
        || typeof fields.description !== 'string' || !fields.description.trim()
        || !['false', 'off', 'no', '0'].includes(String(fields['disable-model-invocation'] ?? false).toLowerCase())) {
      throw new Error('技能缺少有效名称或描述，或禁止模型调用。');
    }
    return {
      name: fields.name,
      description: fields.description.trim(),
      directory,
      instructions: fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').slice(0, 16_384),
    };
  }

  list(settings = this.readSettings()) {
    const skills = new Map();
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try {
        const skill = this.describe(path.join(this.root, entry.name));
        skills.set(skill.name, skill);
      } catch { /* Ignore unrelated folders, like the runtime discovery pass. */ }
    }
    for (const { name, directory } of settings.imported) {
      if (skills.has(name)) continue;
      try {
        const skill = this.describe(directory);
        if (skill.name !== name) throw new Error('Skill changed');
        skills.set(name, { ...skill, imported: true });
      } catch {
        skills.set(name, { name, imported: true, missing: true, description: '原文件夹不可用或技能已更名，请移除后重新添加。' });
      }
    }
    return Array.from(skills.values(), skill => ({ ...skill, enabled: !skill.missing && !settings.disabled.includes(skill.name) }));
  }

  update({ action, name }, selectedDirectory) {
    const settings = this.readSettings();
    const skills = this.list(settings);
    if (action === 'add') {
      let selected;
      try { selected = this.describe(fs.realpathSync(selectedDirectory)); }
      catch { throw new Error('请选择含有效 SKILL.md 的技能文件夹，需提供名称、描述并允许模型调用。'); }
      if (skills.some(skill => skill.name === selected.name)) throw new Error('已存在同名技能。');
      settings.imported.push({ name: selected.name, directory: selected.directory });
    } else {
      const skill = skills.find(item => item.name === name);
      if (!skill || !['enable', 'disable', 'remove'].includes(action)) throw new Error('无效的技能操作。');
      settings.disabled = settings.disabled.filter(item => item !== name);
      if (action === 'disable') settings.disabled.push(name);
      if (action === 'remove') {
        if (!skill.imported) throw new Error('无法移除内置技能。');
        settings.imported = settings.imported.filter(item => item.name !== name);
      }
    }
    fs.writeFileSync(`${this.filePath}.tmp`, JSON.stringify(settings, null, 2), { mode: 0o600 });
    fs.renameSync(`${this.filePath}.tmp`, this.filePath);
  }

  // DSH scans immediate children of each root. Junctions keep bundle resources
  // available and let concurrent runs have different selections without moving files.
  prepareRoot(runDirectory) {
    const settings = this.readSettings();
    if (!settings.disabled.length && !settings.imported.length) return null;
    const root = path.join(runDirectory, 'skills');
    fs.mkdirSync(root);
    for (const skill of this.list(settings)) {
      if (skill.enabled) fs.symlinkSync(skill.directory, path.join(root, skill.name), 'junction');
    }
    return root;
  }
}

module.exports = { DshSkills };
