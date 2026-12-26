import type { AtomDocMeta } from "../components/AtomicDocStage.tsx";
import type { GeneralAtomRouteId, NavigationAtomRouteId } from "../nav-catalog.ts";
import type { V26AtomRouteId } from "./atom-docs-v26.ts";

export const GENERAL_AND_NAV_ATOM_DOCS: Record<
  GeneralAtomRouteId | Exclude<NavigationAtomRouteId, V26AtomRouteId>,
  AtomDocMeta
> = {
  "atom-button": {
    importPath: 'import { Button, Icon, IconButton, Kbd } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { Button, Icon, IconButton, Kbd } from "@silan/ui/components";

export function ButtonExample() {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="primary" shortcut="↵">保存修改</Button>
      <Button variant="accent" shape="pill">确认授权</Button>
      <Button variant="secondary">取消</Button>
      <Button variant="danger-ghost">撤销</Button>
      <IconButton aria-label="快捷检索" tooltip="打开搜索" shortcut="⌘K">
        <Icon name="search" size="sm" />
      </IconButton>
      <Kbd>⌘K</Kbd>
    </div>
  );
}`,
    props: [
      { name: "variant", type: '"primary" | "accent" | "secondary" | "ghost" | "danger" | "danger-ghost"', defaultValue: '"secondary"', description: "按钮视觉语义；accent 自动跟随当前主题色" },
      { name: "size", type: '"sm" | "md" | "lg"', defaultValue: '"md"', description: "按钮高度与字号阶梯" },
      { name: "shape", type: '"default" | "pill"', defaultValue: '"default"', description: "8px 标准圆角或全圆胶囊形态" },
      { name: "loading", type: "boolean", defaultValue: "false", description: "原位加载态，保留焦点与宽度防跳动" },
      { name: "shortcut", type: "ReactNode", description: "在尾部渲染键盘快捷键徽标" },
    ],
  },
  "atom-input": {
    importPath: 'import { Field, Input, InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Field,
  Icon,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@silan/ui/components";

export function InputExample() {
  return (
    <div className="flex flex-col gap-4">
      <Field.Root>
        <Field.Label optionalLabel="必填">空间名称</Field.Label>
        <Input
          clearable
          leading={<Icon name="folder" size="xs" />}
          placeholder="输入空间名称…"
        />
        <Field.Footer>
          <Field.Helper>仅存于本机加密空间，可随时重命名。</Field.Helper>
          <Field.Counter current={6} max={24} />
        </Field.Footer>
      </Field.Root>

      <InputGroup>
        <InputGroupAddon align="inline-start">
          <InputGroupText>silan://</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput placeholder="travel-kyoto" />
      </InputGroup>
    </div>
  );
}`,
    props: [
      { name: "value / onValueChange", type: "string / (v: string) => void", description: "受控文本值与变更回调" },
      { name: "clearable", type: "boolean", defaultValue: "false", description: "输入非空时展示一键清空按钮" },
      { name: "leading / trailing", type: "ReactNode", description: "输入框前后图标或单位插槽" },
      { name: "Field.Root[invalid]", type: "boolean", defaultValue: "false", description: "自动透传错误边界与 aria-invalid" },
    ],
  },
  "atom-textarea": {
    importPath: 'import { Editable, EditableArea, EditableInput, EditablePreview, Textarea } from "@silan/ui/components";',
    sourceTag: "coss ui + Dice UI",
    code: `import {
  Editable,
  EditableArea,
  EditableInput,
  EditablePreview,
  Textarea,
} from "@silan/ui/components";

export function TextareaEditableExample() {
  return (
    <div className="flex flex-col gap-4">
      <Editable defaultValue="2026 秋季京都 5 日行程清单" autosize>
        <EditableArea>
          <EditablePreview className="text-lg font-semibold" />
          <EditableInput className="text-lg font-semibold" />
        </EditableArea>
      </Editable>
      <Textarea autoResize placeholder="写下简短说明…" />
    </div>
  );
}`,
    props: [
      { name: "autoResize", type: "boolean", defaultValue: "false", description: "Textarea 随内容自动伸展高度" },
      { name: "Editable[triggerMode]", type: '"click" | "dblclick" | "focus"', defaultValue: '"click"', description: "进入行内编辑态的触发方式" },
      { name: "Editable[onSubmit]", type: "(value: string) => void", description: "回车或失焦提交新标题时触发" },
    ],
  },
  "atom-select": {
    importPath: 'import { Autocomplete, Combobox, Select } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { Select } from "@silan/ui/components";

const TERM_ITEMS = {
  once: "仅限本次",
  today: "今天内有效",
  "7d": "7 天内有效",
};

export function SelectExample() {
  return (
    <Select.Root defaultValue="7d" items={TERM_ITEMS}>
      <Select.Trigger>
        <Select.Value placeholder="选择授权期限" />
      </Select.Trigger>
      <Select.Portal>
        <Select.Content>
          <Select.Item value="once">仅限本次</Select.Item>
          <Select.Item value="today" description="今日 23:59 失效">
            今天内有效
          </Select.Item>
          <Select.Item value="7d" description="推荐范围">
            7 天内有效
          </Select.Item>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}`,
    props: [
      { name: "items", type: "Record<string, string>", description: "值到展示文案的映射表，保证初态直接显示中文标签" },
      { name: "value / onValueChange", type: "string / (v: string) => void", description: "受控选中值与变更回调" },
      { name: "Combobox[items]", type: "readonly T[]", description: "支持实时键入过滤的选项数组" },
    ],
  },
  "atom-switch": {
    importPath: 'import { Switch } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { Switch } from "@silan/ui/components";

export function SwitchExample() {
  return (
    <div className="flex flex-col gap-4">
      <Switch
        defaultChecked
        label="离页自动继续"
        description="切换页面后后台继续整理当前任务"
      />
      <Switch size="sm" label="本机自动快照" />
    </div>
  );
}`,
    props: [
      { name: "checked / defaultChecked", type: "boolean", defaultValue: "false", description: "开关状态；开启态自动联动当前主题色" },
      { name: "size", type: '"sm" | "md"', defaultValue: '"md"', description: "紧凑或标准轨道尺寸" },
      { name: "label / description", type: "ReactNode", description: "配套主标签与说明文案，自动绑定无障碍关联" },
    ],
  },
  "atom-checkbox-radio": {
    importPath: 'import { Checkbox, Radio, RadioGroup } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { Checkbox, Radio, RadioGroup } from "@silan/ui/components";

export function CheckboxRadioExample() {
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <Checkbox.Group
        defaultValue={["notes"]}
        allValues={["notes", "files"]}
      >
        <Checkbox parent label="全部本地来源" />
        <Checkbox value="notes" indent label="动态笔记" />
        <Checkbox value="files" indent label="授权文件" />
      </Checkbox.Group>

      <RadioGroup defaultValue="local">
        <label className="flex items-center gap-2 text-sm">
          <Radio value="local" /> 仅存于本机
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Radio value="sync" /> 跨本人设备加密同步
        </label>
      </RadioGroup>
    </div>
  );
}`,
    props: [
      { name: "Checkbox.Group[allValues]", type: "string[]", description: "配合 parent 复选框自动计算全选与半选态" },
      { name: "RadioGroup[value]", type: "string", description: "当前选中的单选项值，选中圆点联动主题色" },
    ],
  },
  "atom-slider-progress": {
    importPath: 'import { Meter, Progress, Slider, SliderValue } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  Progress,
  Slider,
  SliderValue,
} from "@silan/ui/components";

export function SliderProgressExample() {
  return (
    <div className="flex w-full max-w-md flex-col gap-6">
      <Slider defaultValue={[65]} max={100}>
        <div className="mb-2 flex justify-between text-xs">
          <span>上下文保留比例</span>
          <SliderValue />
        </div>
      </Slider>
      <Progress value={72} />
      <Meter value={48}>
        <MeterLabel>本地加密空间占用（48%）</MeterLabel>
        <MeterTrack>
          <MeterIndicator />
        </MeterTrack>
      </Meter>
    </div>
  );
}`,
    props: [
      { name: "Slider[value / defaultValue]", type: "number | number[]", description: "支持单滑块与双端区间滑块，指示条联动主题色" },
      { name: "Progress[value]", type: "number | null", description: "0–100 确定进度或 null 不确定加载态" },
      { name: "Meter[value]", type: "number", description: "静态容量、配额或健康度计量条" },
    ],
  },
  "atom-number-otp": {
    importPath: 'import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot, NumberField } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "@silan/ui/components";

export function NumberOtpExample() {
  return (
    <div className="flex flex-col gap-6">
      <NumberField defaultValue={7} min={1} max={30}>
        <NumberFieldGroup>
          <NumberFieldDecrement />
          <NumberFieldInput />
          <NumberFieldIncrement />
        </NumberFieldGroup>
      </NumberField>

      <InputOTP maxLength={6}>
        <InputOTPGroup>
          <InputOTPSlot index={0} />
          <InputOTPSlot index={1} />
          <InputOTPSlot index={2} />
        </InputOTPGroup>
        <InputOTPSeparator />
        <InputOTPGroup>
          <InputOTPSlot index={3} />
          <InputOTPSlot index={4} />
          <InputOTPSlot index={5} />
        </InputOTPGroup>
      </InputOTP>
    </div>
  );
}`,
    props: [
      { name: "NumberField[min / max / step]", type: "number", description: "数值边界与步进增量，支持拖拽标签微调" },
      { name: "InputOTP[maxLength]", type: "number", description: "配对码或一次性校验码槽位数，支持整段粘贴" },
    ],
  },
  "atom-dialog": {
    importPath: 'import { AlertDialog, Dialog } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { AlertDialog, Button, Dialog } from "@silan/ui/components";

export function DialogExample() {
  return (
    <div className="flex gap-3">
      <Dialog.Root>
        <Dialog.Trigger
          render={<Button variant="primary">打开对话框</Button>}
        />
        <Dialog.Portal>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>新建协作空间</Dialog.Title>
              <Dialog.Description>
                独立管理该主题的笔记与权限边界。
              </Dialog.Description>
            </Dialog.Header>
            <Dialog.Footer>
              <Dialog.Close render={<Button>取消</Button>} />
              <Dialog.Close
                render={<Button variant="accent">创建</Button>}
              />
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AlertDialog.Root>
        <AlertDialog.Trigger
          render={<Button variant="danger-ghost">危险确认</Button>}
        />
        <AlertDialog.Portal>
          <AlertDialog.Content>
            <AlertDialog.Eyebrow tone="danger">
              不可撤回
            </AlertDialog.Eyebrow>
            <AlertDialog.Title>彻底清除本条记录？</AlertDialog.Title>
            <AlertDialog.Footer>
              <AlertDialog.Cancel render={<Button>取消</Button>} />
              <AlertDialog.Action
                render={<Button variant="danger">确认清除</Button>}
              />
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}`,
    props: [
      { name: "open / onOpenChange", type: "boolean / (open: boolean) => void", description: "受控开关状态" },
      { name: "AlertDialog.Cancel", type: "Base UI Action", description: "危险弹窗默认初始焦点落在安全取消项" },
    ],
  },
  "atom-sheet-drawer": {
    importPath: 'import { Drawer, Sheet, SheetPopup, SheetTrigger } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Button,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
} from "@silan/ui/components";

export function SheetExample() {
  return (
    <Sheet>
      <SheetTrigger
        render={<Button variant="secondary">打开侧滑抽屉</Button>}
      />
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>空间权限详情</SheetTitle>
          <SheetDescription>
            查看当前目录的读写边界与最近访问记录。
          </SheetDescription>
        </SheetHeader>
        <SheetPanel>正文内容区</SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}`,
    props: [
      { name: "SheetPopup[side]", type: '"right" | "left" | "top" | "bottom"', defaultValue: '"right"', description: "抽屉滑出方向，支持 inset 浮起外观" },
      { name: "Drawer[swipeDirection]", type: '"down" | "right" | "left"', defaultValue: '"down"', description: "支持触控与鼠标拖动手势关闭" },
    ],
  },
  "atom-popover-hover": {
    importPath: 'import { HoverCard, HoverCardContent, HoverCardTrigger, Popover } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Button,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Popover,
} from "@silan/ui/components";

export function PopoverHoverExample() {
  return (
    <div className="flex gap-3">
      <Popover.Root>
        <Popover.Trigger
          render={<Button variant="secondary">打开浮层</Button>}
        />
        <Popover.Portal>
          <Popover.Content size="sm">
            <Popover.Title>引用原文</Popover.Title>
            <Popover.Description>
              仅在本机打开，不发起任何外部请求。
            </Popover.Description>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <HoverCard>
        <HoverCardTrigger
          delay={150}
          render={<Button variant="ghost">悬停预览文档</Button>}
        />
        <HoverCardContent className="w-72 p-4">
          京都秋季 5 日行程清单摘要
        </HoverCardContent>
      </HoverCard>
    </div>
  );
}`,
    props: [
      { name: "Popover.Content[side / align]", type: '"top" | "bottom" | "left" | "right"', defaultValue: '"bottom"', description: "锚点定位方向，自动防视口裁切" },
      { name: "HoverCardTrigger[delay]", type: "number", defaultValue: "150", description: "悬停展开延迟毫秒数，防止扫过误触" },
    ],
  },
  "atom-menu": {
    importPath: 'import { ContextMenu, Menu } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { Button, Icon, Menu } from "@silan/ui/components";

export function MenuExample() {
  return (
    <Menu.Root>
      <Menu.Trigger
        render={<Button variant="secondary">文档操作</Button>}
      />
      <Menu.Portal>
        <Menu.Content>
          <Menu.Group>
            <Menu.GroupLabel>常用动作</Menu.GroupLabel>
            <Menu.Item
              leading={<Icon name="copy" size="xs" />}
              shortcut="⌘C"
            >
              复制 Markdown
            </Menu.Item>
            <Menu.CheckboxItem defaultChecked>
              置顶到侧栏
            </Menu.CheckboxItem>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Item
            tone="danger"
            leading={<Icon name="trash-2" size="xs" />}
          >
            移至废纸篓
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}`,
    props: [
      { name: "Menu.Group", type: "Base UI Group", description: "使用 Menu.GroupLabel 时必须由 Menu.Group 包裹" },
      { name: "Menu.Item[tone]", type: '"default" | "danger"', defaultValue: '"default"', description: "危险操作项使用柔和警示红文本" },
      { name: "ContextMenu.Root", type: "Base UI ContextMenu", description: "右键触发相同视觉体系的上下文菜单" },
    ],
  },
  "atom-tooltip": {
    importPath: 'import { Tooltip } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { Button, Tooltip } from "@silan/ui/components";

export function TooltipExample() {
  return (
    <Tooltip.Provider delay={120}>
      <Tooltip content="折叠或展开主侧边栏" shortcut="⌘B">
        <Button variant="secondary">悬停查看提示</Button>
      </Tooltip>
    </Tooltip.Provider>
  );
}`,
    props: [
      { name: "content", type: "ReactNode", description: "悬停提示主文案" },
      { name: "shortcut", type: "string", description: "内嵌于气泡尾部的键盘快捷键提示" },
      { name: "side", type: '"top" | "right" | "bottom" | "left"', defaultValue: '"top"', description: "气泡弹出方位" },
    ],
  },
  "atom-tabs": {
    importPath: 'import { SegmentedControl, Tabs, ToggleGroup, ToggleGroupItem } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import { SegmentedControl, Tabs } from "@silan/ui/components";

export function TabsExample() {
  return (
    <div className="flex flex-col gap-6">
      <Tabs.Root variant="underline" defaultValue="doc" accentIndicator>
        <Tabs.List>
          <Tabs.Tab value="doc">文档正文</Tabs.Tab>
          <Tabs.Tab value="refs" count={3}>引用来源</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="doc">当前动态笔记正文区域。</Tabs.Content>
        <Tabs.Content value="refs">已关联 3 份本地文档。</Tabs.Content>
      </Tabs.Root>

      <SegmentedControl aria-label="视图切换" defaultValue="today">
        <SegmentedControl.Item value="inbox">收件箱</SegmentedControl.Item>
        <SegmentedControl.Item value="today">今天</SegmentedControl.Item>
        <SegmentedControl.Item value="all">全部</SegmentedControl.Item>
      </SegmentedControl>
    </div>
  );
}`,
    props: [
      { name: "Tabs.Root[variant]", type: '"underline" | "pill"', defaultValue: '"underline"', description: "Craft 风格底线页签或轻胶囊页签" },
      { name: "SegmentedControl[size]", type: '"sm" | "md"', defaultValue: '"md"', description: "双/三项互斥切换滑块控制器" },
      { name: "ToggleGroup[multiple]", type: "boolean", defaultValue: "false", description: "支持单选或多选工具栏格式切换" },
    ],
  },
  "atom-card-frame": {
    importPath: 'import { Card, CardFooter, ContentCard, Frame, FramePanel, Group } from "@silan/ui/components";',
    sourceTag: "coss ui + Craft Card",
    code: `import {
  Button,
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  ContentCard,
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@silan/ui/components";

export function CardFrameExample() {
  return (
    <div className="grid gap-4 rounded-2xl bg-card-tray p-5 sm:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>空间同步与保护</CardTitle>
          <CardDescription>本地加密存储，自动留存快照。</CardDescription>
        </CardHeader>
        <CardPanel>每次整理前自动生成可还原回滚点。</CardPanel>
        <CardFooter surface="tinted" className="justify-end">
          <Button size="sm" variant="primary">保存配置</Button>
        </CardFooter>
      </Card>

      <ContentCard
        tone="mist"
        title="京都秋季 5 日慢逛手册"
        meta="京都秋季旅行 · 刚刚更新"
        preview="清晨 07:30 走岚山竹林与渡月桥，总预算 ¥8,600。"
        footer={<span>6 篇文档 · 仅存本机</span>}
      />

      <Frame className="sm:col-span-2">
        <FrameHeader>
          <FrameTitle>本机备份与权限</FrameTitle>
        </FrameHeader>
        <FramePanel>增量回滚快照 · 已开启</FramePanel>
        <FramePanel>外部访问策略 · 未确认前默认拦截</FramePanel>
      </Frame>
    </div>
  );
}`,
    props: [
      { name: "Card[variant]", type: '"elevated" | "subtle" | "outlined" | "interactive"', defaultValue: '"elevated"', description: "双层物理投影实体卡、柔底嵌卡、发丝线框或悬停微抬交互卡" },
      { name: "CardFooter[surface]", type: '"plain" | "tinted"', defaultValue: '"plain"', description: "tinted 模式自动呈现微灰分舱底栏与顶部发丝分隔线" },
      { name: "ContentCard[tone]", type: '"mist" | "warm" | "sage" | "stone" | "none"', defaultValue: '"mist"', description: "Craft 风格低饱和氛围纸面边衬 + 纯白内容预览卡" },
      { name: "Frame / FramePanel", type: "Compound", description: "柔和托盘底框与严格同心内嵌面板，适合高密度配置与分组" },
    ],
  },
  "atom-badge-avatar": {
    importPath: 'import { Avatar, AvatarFallback, Badge, Spinner, StatusDot } from "@silan/ui/components";',
    sourceTag: "coss ui + Silan",
    code: `import {
  Avatar,
  AvatarFallback,
  Badge,
  StatusDot,
} from "@silan/ui/components";

export function BadgeAvatarExample() {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Badge variant="soft" tone="accent">7 天内有效</Badge>
      <Badge variant="soft" tone="success">已校验</Badge>
      <StatusDot status="working" />
      <Avatar>
        <AvatarFallback>SL</AvatarFallback>
      </Avatar>
    </div>
  );
}`,
    props: [
      { name: "Badge[variant]", type: '"plain" | "soft" | "outline"', defaultValue: '"soft"', description: "纯字眉标、柔底徽章或细描边" },
      { name: "Badge[tone]", type: '"neutral" | "accent" | "success" | "warning" | "danger"', defaultValue: '"neutral"', description: "语义色系，accent 随主题色联动" },
      { name: "StatusDot[status]", type: '"thinking" | "working" | "waiting" | "done" | "error"', description: "实时任务状态呼吸灯" },
    ],
  },
  "atom-alert-toast": {
    importPath: 'import { Alert, AlertDescription, AlertTitle, toastManager } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  toastManager,
} from "@silan/ui/components";

export function AlertToastExample() {
  return (
    <div className="flex flex-col gap-4">
      <Alert variant="info">
        <AlertTitle>本地索引校验通过</AlertTitle>
        <AlertDescription>
          14 篇动态笔记已完成离线加密校验。
        </AlertDescription>
      </Alert>
      <Button
        variant="accent"
        onClick={() =>
          toastManager.add({ title: "已保存快照", type: "success" })
        }
      >
        弹出轻通知
      </Button>
    </div>
  );
}`,
    props: [
      { name: "Alert[variant]", type: '"default" | "info" | "success" | "warning" | "error"', defaultValue: '"default"', description: "页面内联横幅语义样式" },
      { name: "toastManager.add", type: "(opts: { title, description?, type? }) => string", description: "无全局 store 耦合的纯函数通知派发器" },
    ],
  },
  "atom-accordion": {
    importPath: 'import { Accordion, AccordionItem, AccordionPanel, AccordionTrigger, Collapsible } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Accordion,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from "@silan/ui/components";

export function AccordionExample() {
  return (
    <Accordion defaultValue={["q1"]}>
      <AccordionItem value="q1">
        <AccordionTrigger>什么是本机优先存储？</AccordionTrigger>
        <AccordionPanel>
          笔记与历史均保存在本机，断网也能完整阅读与编辑。
        </AccordionPanel>
      </AccordionItem>
      <AccordionItem value="q2">
        <AccordionTrigger>权限到期后会怎样？</AccordionTrigger>
        <AccordionPanel>
          限时授权到期自动失效，外部动作需重新确认。
        </AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}`,
    props: [
      { name: "Accordion[multiple]", type: "boolean", defaultValue: "false", description: "是否允许同时展开多个条目" },
      { name: "Collapsible[defaultOpen]", type: "boolean", defaultValue: "false", description: "轻量单区块折叠原语" },
    ],
  },
  "atom-table-pagination": {
    importPath: 'import { Pagination, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@silan/ui/components";

export function TablePaginationExample() {
  return (
    <div className="flex flex-col gap-4">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>名称</TableHead>
            <TableHead>空间</TableHead>
            <TableHead>更新时间</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>京都 5 日行程清单</TableCell>
            <TableCell>旅行规划</TableCell>
            <TableCell>5 分钟前</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            <PaginationLink isActive href="#1">1</PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationLink href="#2">2</PaginationLink>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}`,
    props: [
      { name: "Table", type: "HTML Table", description: "发丝分隔线基础表格；如需排序/筛选请选用 DataTable" },
      { name: "PaginationLink[isActive]", type: "boolean", defaultValue: "false", description: "高亮当前页码按钮" },
    ],
  },
  "atom-breadcrumb-empty": {
    importPath: 'import { Breadcrumb, Empty, Skeleton } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@silan/ui/components";

export function BreadcrumbEmptyExample() {
  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="#spaces">全部空间</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>京都秋季行程</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>还没有置顶文档</EmptyTitle>
          <EmptyDescription>
            把常用页面置顶到侧栏，随时一键直达。
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}`,
    props: [
      { name: "BreadcrumbPage", type: "span[aria-current=page]", description: "表示当前页面末级节点" },
      { name: "Empty", type: "Container", description: "低噪音温和引导空态布局" },
      { name: "Skeleton", type: "div", description: "匹配正文或卡片尺寸的柔和占位骨架" },
    ],
  },
  "atom-calendar": {
    importPath: 'import { Calendar, formatCalendarDate } from "@silan/ui/components";',
    sourceTag: "coss ui · DayPicker",
    code: `import { Calendar, formatCalendarDate } from "@silan/ui/components";
import { useState } from "react";

export function CalendarExample() {
  const [date, setDate] = useState<Date | undefined>(
    new Date(2026, 11, 26),
  );
  return (
    <div>
      <Calendar mode="single" selected={date} onSelect={setDate} />
      <p className="mt-2 text-xs">已选：{formatCalendarDate(date)}</p>
    </div>
  );
}`,
    props: [
      { name: "mode", type: '"single" | "range" | "multiple"', defaultValue: '"single"', description: "支持单日、连续区间或多选日期" },
      { name: "formatCalendarDate", type: "(date?: Date) => string", description: "按本地日历输出 YYYY-MM-DD，杜绝时区偏移" },
    ],
  },
  "atom-command-toolbar": {
    importPath: 'import { Command, Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
} from "@silan/ui/components";

export function CommandToolbarExample() {
  const items = [
    { value: "today", label: "打开今日计划" },
    { value: "note", label: "新建动态笔记" },
  ];
  return (
    <div className="flex flex-col gap-5">
      <Toolbar>
        <ToolbarGroup>
          <ToolbarButton>加粗</ToolbarButton>
          <ToolbarButton>斜体</ToolbarButton>
          <ToolbarButton>插入链接</ToolbarButton>
        </ToolbarGroup>
      </Toolbar>
      <Command items={items}>
        <CommandInput placeholder="搜索文档或指令…" />
        <CommandPanel>
          <CommandList>
            {(item) => (
              <CommandItem key={item.value} value={item.label}>
                {item.label}
              </CommandItem>
            )}
          </CommandList>
        </CommandPanel>
      </Command>
    </div>
  );
}`,
    props: [
      { name: "CommandDialog", type: "Modal Command", description: "配合 ⌘K 唤起全局命令检索弹窗" },
      { name: "Toolbar", type: "Base UI Toolbar", description: "内置方向键漫游焦点的无障碍操作条" },
    ],
  },
  "atom-sidebar": {
    importPath: 'import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarProvider, SidebarTrigger } from "@silan/ui/components";',
    sourceTag: "coss ui · Base UI",
    code: `import {
  Icon,
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@silan/ui/components";

export function SidebarExample() {
  return (
    <SidebarProvider contained defaultOpen>
      <Sidebar collapsible="icon">
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>个人工作区</SidebarGroupLabel>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton isActive tooltip="今日概览 · ⌘1">
                  <Icon name="home" size="xs" />
                  <span>今日概览</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <SidebarInset>
        <header className="flex h-12 items-center gap-2 border-b px-4">
          <SidebarTrigger />
          <span className="text-sm font-medium">
            按 ⌘B 收起为 54px 图标轨
          </span>
        </header>
      </SidebarInset>
    </SidebarProvider>
  );
}`,
    props: [
      { name: "collapsible", type: '"icon" | "offcanvas" | "none"', defaultValue: '"icon"', description: "icon 模式收起为 54px 极细居中图标轨，悬停自动弹 Tooltip" },
      { name: "open / onOpenChange", type: "boolean / (open: boolean) => void", description: "受控展开/收起状态，默认支持 ⌘B 快捷键切换" },
      { name: "contained", type: "boolean", defaultValue: "false", description: "设为 true 时限定在父容器内渲染，不占满整个视口" },
      { name: "SidebarMenuButton[tooltip]", type: "string | TooltipPopupProps", description: "仅在收起为图标轨态时自动悬停弹出右侧中文提示" },
    ],
  },
  "atom-right-inspector": {
    importPath: 'import { RightInspector, RightInspectorAction, RightInspectorBody, RightInspectorHeader, RightInspectorInsertCard, RightInspectorRow, RightInspectorSection, RightInspectorStylePreview, RightInspectorTabs } from "@silan/ui/components";',
    sourceTag: "Silan Craft Inspector",
    code: `import {
  Icon,
  RightInspector,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorInsertCard,
  RightInspectorSection,
  RightInspectorTabs,
} from "@silan/ui/components";
import { useState } from "react";

type TabId = "insert" | "format" | "style" | "info";

export function RightInspectorExample() {
  const [tab, setTab] = useState<TabId>("insert");
  return (
    <RightInspector open>
      <RightInspectorHeader onClose={() => {}}>
        <RightInspectorTabs
          value={tab}
          onValueChange={setTab}
          items={[
            { id: "insert", label: "插入" },
            { id: "format", label: "格式" },
            { id: "style", label: "样式" },
            { id: "info", label: "信息" },
          ]}
        />
      </RightInspectorHeader>
      <RightInspectorBody>
        <RightInspectorSection title="常用内容块">
          <RightInspectorInsertCard
            icon={<Icon name="file-text" size="xs" />}
            label="子页面"
          />
          <RightInspectorInsertCard
            icon={<Icon name="check-circle" size="xs" />}
            label="待办清单"
          />
        </RightInspectorSection>
      </RightInspectorBody>
    </RightInspector>
  );
}`,
    props: [
      { name: "open", type: "boolean", defaultValue: "true", description: "控制右侧检查器展开或收起" },
      { name: "widthClassName", type: "string", defaultValue: '"w-75"', description: "默认 300px 宽幅，也可放进 ResizablePanel 实现自由拖拽调宽" },
      { name: "RightInspectorTabs", type: "{ items, value, onValueChange }", description: "纯文本无框顶栏页签，底部 2px 主题色细线指示当前项" },
      { name: "RightInspectorInsertCard", type: "{ icon?, label, showHandle? }", description: "Craft 风格纯白圆角插入胶囊，内置 6 点拖拽手柄" },
    ],
  },
  "atom-resizable": {
    importPath: 'import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@silan/ui/components";',
    sourceTag: "react-resizable-panels",
    code: `import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@silan/ui/components";

export function ResizableExample() {
  return (
    <ResizablePanelGroup
      orientation="horizontal"
      className="h-64 rounded-2xl border"
    >
      <ResizablePanel defaultSize="26%" minSize="18%">
        左侧导航
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel defaultSize="48%" minSize="30%">
        主纸面画布
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel defaultSize="26%" minSize="18%">
        右侧检查器
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}`,
    props: [
      { name: "orientation", type: '"horizontal" | "vertical"', defaultValue: '"horizontal"', description: "水平分栏或上下分栏方向" },
      { name: "ResizableHandle[withHandle]", type: "boolean", defaultValue: "false", description: "在发丝分割线中点渲染柔和拖拽握柄" },
    ],
  },
};
