import { Input } from "./Input.tsx";

export function InputVariantsExample() {
  return (
    <div className="space-y-3 max-w-sm">
      <Input
        label="搜索内容"
        prefixIcon="search"
        placeholder="输入关键词…"
        clearable
        defaultValue="冬季刊打样"
      />
      <Input
        label="访问密钥"
        variant="surface"
        revealable
        defaultValue="sk-silan-demo-token"
        hint="仅保存在本机密钥库"
      />
      <Input
        variant="underline"
        placeholder="无标题文档"
        error="标题不能为空"
      />
    </div>
  );
}
