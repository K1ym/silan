import {
  AlertDialog,
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  Badge,
  Button,
  Checkbox,
  Combobox,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  Dialog,
  Drawer,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  DrawerTrigger,
  Editable,
  EditableArea,
  EditableCancel,
  EditableInput,
  EditableLabel,
  EditablePreview,
  EditableSubmit,
  EditableToolbar,
  EditableTrigger,
  Field,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Icon,
  IconButton,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
  Kbd,
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Popover,
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
  Radio,
  RadioGroup,
  SegmentedControl,
  Select,
  Separator,
  Sheet,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
  Slider,
  SliderValue,
  Switch,
  Textarea,
  toastManager,
} from "@silan/ui/components";
import { useState } from "react";
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { findNavItem, type GeneralAtomRouteId } from "../nav-catalog.ts";

export type GeneralAtomARouteId = Extract<
  GeneralAtomRouteId,
  | "atom-button"
  | "atom-input"
  | "atom-textarea"
  | "atom-select"
  | "atom-switch"
  | "atom-checkbox-radio"
  | "atom-slider-progress"
  | "atom-number-otp"
  | "atom-dialog"
  | "atom-sheet-drawer"
  | "atom-popover-hover"
>;

const SELECT_TERM_ITEMS: Record<string, string> = {
  once: "仅限本次",
  today: "今天内有效",
  "7d": "7 天内有效",
  until_revoked: "持续有效直到撤销",
};

interface Props {
  route: GeneralAtomARouteId;
  theme: "light" | "dark";
}

export function AtomsGeneralAView({ route, theme }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  const [btnSize, setBtnSize] = useState<"sm" | "md" | "lg">("md");
  const [btnLoading, setBtnLoading] = useState(false);
  const [inputVal, setInputVal] = useState("京都秋季旅行规划");
  const [inputInvalid, setInputInvalid] = useState(false);
  const [editableVal, setEditableVal] = useState("2026 秋季京都 5 日行程清单");
  const [selectVal, setSelectVal] = useState("7d");
  const [checks, setChecks] = useState<string[]>(["notes"]);
  const [radioVal, setRadioVal] = useState("local");
  const [sliderVal, setSliderVal] = useState<number[]>([64]);
  const [daysVal, setDaysVal] = useState<number | null>(7);
  const [otpVal, setOtpVal] = useState("4829");

  if (route === "atom-button") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <>
            <SegmentedControl
              aria-label="按钮尺寸"
              size="sm"
              value={btnSize}
              onValueChange={(v) => setBtnSize(v as "sm" | "md" | "lg")}
            >
              <SegmentedControl.Item value="sm">小</SegmentedControl.Item>
              <SegmentedControl.Item value="md">标准</SegmentedControl.Item>
              <SegmentedControl.Item value="lg">大</SegmentedControl.Item>
            </SegmentedControl>
            <Switch size="sm" checked={btnLoading} onCheckedChange={setBtnLoading} label="加载态" />
          </>
        }
      >
        <div className="flex flex-col items-center gap-7">
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button variant="primary" size={btnSize} loading={btnLoading} shortcut="↵">
              主要操作
            </Button>
            <Button variant="accent" size={btnSize} loading={btnLoading} shape="pill">
              主题确认
            </Button>
            <Button variant="secondary" size={btnSize} loading={btnLoading}>
              次要操作
            </Button>
            <Button variant="ghost" size={btnSize}>
              轻按钮
            </Button>
            <Button variant="danger" size={btnSize}>
              彻底遗忘
            </Button>
            <Button variant="danger-ghost" size={btnSize}>
              撤销授权
            </Button>
          </div>
          <Separator className="w-72" />
          <div className="flex flex-wrap items-center justify-center gap-3">
            <IconButton
              aria-label="收藏"
              variant="secondary"
              size={btnSize}
              tooltip="加入星标"
              shortcut="⌘D"
            >
              <Icon name="star" size="sm" />
            </IconButton>
            <IconButton
              aria-label="搜索"
              variant="ghost"
              size={btnSize}
              tooltip="快捷检索"
              shortcut="⌘K"
            >
              <Icon name="search" size="sm" />
            </IconButton>
            <IconButton aria-label="新建" variant="primary" shape="circle" size={btnSize}>
              <Icon name="plus" size="sm" />
            </IconButton>
            <span className="ml-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              快捷键 <Kbd>⌘</Kbd> <Kbd>K</Kbd> <Kbd>↵</Kbd>
            </span>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-input") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        controls={
          <Switch
            size="sm"
            checked={inputInvalid}
            onCheckedChange={setInputInvalid}
            label="校验报错态"
          />
        }
      >
        <div className="flex w-full max-w-md flex-col gap-5">
          <Field.Root invalid={inputInvalid}>
            <Field.Label optionalLabel="必填">空间名称</Field.Label>
            <Input
              value={inputVal}
              onValueChange={setInputVal}
              clearable
              leading={<Icon name="folder" size="xs" />}
              placeholder="输入个人空间名称…"
            />
            <Field.Footer>
              {inputInvalid ? (
                <Field.Error>空间名称不能为空且不超过 20 字</Field.Error>
              ) : (
                <Field.Helper>仅存于本机加密容器，可随时重命名。</Field.Helper>
              )}
              <Field.Counter current={inputVal.length} max={20} />
            </Field.Footer>
          </Field.Root>

          <Field.Root>
            <Field.Label>组合前缀输入框 InputGroup</Field.Label>
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <InputGroupText>silan://</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput defaultValue="kyoto-autumn" placeholder="输入空间短标识" />
              <InputGroupAddon align="inline-end">
                <InputGroupText>.local</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field.Root>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-textarea") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-lg flex-col gap-6">
          <div className="rounded-xl bg-background p-5 shadow-xs/5">
            <Editable
              value={editableVal}
              onValueChange={setEditableVal}
              onSubmit={(v) =>
                toastManager.add({ title: `已更新标题：${v}`, type: "success" })
              }
            >
              <EditableLabel className="mb-1 block text-xs text-muted-foreground">
                Editable · 点击标题直接行内修改
              </EditableLabel>
              <div className="flex items-center justify-between gap-2">
                <EditableArea className="flex-1">
                  <EditablePreview className="text-base font-semibold text-foreground" />
                  <EditableInput className="text-base font-semibold" />
                </EditableArea>
                <EditableTrigger
                  render={
                    <Button size="sm" variant="ghost">
                      重命名
                    </Button>
                  }
                />
              </div>
              <EditableToolbar className="mt-2">
                <EditableSubmit
                  render={
                    <Button size="sm" variant="accent">
                      保存
                    </Button>
                  }
                />
                <EditableCancel
                  render={
                    <Button size="sm" variant="secondary">
                      取消
                    </Button>
                  }
                />
              </EditableToolbar>
            </Editable>
          </div>

          <Field.Root>
            <Field.Label optionalLabel="自适应增高">多行备注 Textarea</Field.Label>
            <Textarea
              autoResize
              defaultValue="集中存放 5 日行程草稿、交通卡攻略、餐宿预算与同行确认清单。继续键入回车自动平滑增高。"
              placeholder="添加简短说明…"
            />
          </Field.Root>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-select") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="grid w-full max-w-2xl gap-5 sm:grid-cols-3">
          <Field.Root>
            <Field.Label>Select 下拉选择</Field.Label>
            <Select.Root value={selectVal} onValueChange={setSelectVal} items={SELECT_TERM_ITEMS}>
              <Select.Trigger>
                <Select.Value placeholder="选择有效期" />
              </Select.Trigger>
              <Select.Portal>
                <Select.Content>
                  <Select.Item value="once">仅限本次</Select.Item>
                  <Select.Item value="today" description="今日 23:59 自动失效">
                    今天内有效
                  </Select.Item>
                  <Select.Item value="7d" description="推荐范围">
                    7 天内有效
                  </Select.Item>
                  <Select.Separator />
                  <Select.Item value="until_revoked">持续有效直到撤销</Select.Item>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          </Field.Root>

          <Field.Root>
            <Field.Label>Combobox 检索选择</Field.Label>
            <Combobox items={["个人阅读", "旅行规划", "课程资料", "家庭预算", "周度复盘"]}>
              <ComboboxInput placeholder="输入关键字筛选…" />
              <ComboboxPopup>
                <ComboboxList>
                  {(item: string) => (
                    <ComboboxItem key={item} value={item}>
                      {item}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxPopup>
            </Combobox>
          </Field.Root>

          <Field.Root>
            <Field.Label>Autocomplete 补全</Field.Label>
            <Autocomplete items={["岚山晨间步行", "东山寺社慢逛", "宇治茶室路线", "鸭川傍晚散步"]}>
              <AutocompleteInput placeholder="输入路线联想…" />
              <AutocompletePopup>
                <AutocompleteList>
                  {(item: string) => (
                    <AutocompleteItem key={item} value={item}>
                      {item}
                    </AutocompleteItem>
                  )}
                </AutocompleteList>
              </AutocompletePopup>
            </Autocomplete>
          </Field.Root>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-switch") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-md flex-col gap-5 rounded-xl bg-background p-6 shadow-xs/5">
          <Switch
            defaultChecked
            label="离页自动继续"
            description="切换到其他页面时后台继续完成整理，返回后呈现摘要"
          />
          <Separator />
          <Switch
            defaultChecked
            size="sm"
            label="本机增量快照（紧凑尺寸）"
            description="每次批量整理前自动生成一键回滚点"
          />
          <Separator />
          <Switch disabled label="仅只读模式（禁用态）" description="需在空间权限页开启后调整" />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-checkbox-radio") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="grid w-full max-w-xl gap-8 rounded-xl bg-background p-6 shadow-xs/5 sm:grid-cols-2">
          <div className="flex flex-col gap-3">
            <span className="text-xs font-medium text-muted-foreground">
              Checkbox.Group · 层级半选复选
            </span>
            <Checkbox.Group
              value={checks}
              onValueChange={setChecks}
              allValues={["notes", "calendar", "files"]}
            >
              <Checkbox parent label="全部本地资料来源" />
              <Checkbox value="notes" indent label="动态笔记与草稿" />
              <Checkbox value="calendar" indent label="今日日程与提醒" />
              <Checkbox value="files" indent label="授权目录附件" />
            </Checkbox.Group>
          </div>

          <div className="flex flex-col gap-3">
            <span className="text-xs font-medium text-muted-foreground">
              RadioGroup · 同步策略单选
            </span>
            <RadioGroup
              value={radioVal}
              onValueChange={(v) => setRadioVal(String(v))}
              aria-label="存储同步策略"
            >
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                <Radio value="local" />
                <span>仅保存在当前本机</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                <Radio value="p2p" />
                <span>本机加密直连我的其他设备</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                <Radio value="export" />
                <span>手动按周导出归档包</span>
              </label>
            </RadioGroup>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-slider-progress") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-lg flex-col gap-7 rounded-xl bg-background p-6 shadow-xs/5">
          <Slider
            value={sliderVal}
            onValueChange={(v) => setSliderVal(Array.isArray(v) ? v : [v])}
            min={10}
            max={100}
          >
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">上下文自动保留阈值</span>
              <SliderValue className="font-mono text-brand-text" />
            </div>
          </Slider>

          <Progress value={sliderVal[0] ?? 64}>
            <div className="flex items-center justify-between text-xs">
              <ProgressLabel>离线索引构建进度（联动上方滑块）</ProgressLabel>
              <ProgressValue />
            </div>
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>

          <Meter value={42}>
            <div className="flex items-center justify-between text-xs">
              <MeterLabel>本机归档空间用量</MeterLabel>
              <span className="font-mono tabular-nums text-muted-foreground">4.2 GB / 10 GB</span>
            </div>
            <MeterTrack>
              <MeterIndicator />
            </MeterTrack>
          </Meter>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-number-otp") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="grid w-full max-w-xl gap-6 rounded-xl bg-background p-6 shadow-xs/5 sm:grid-cols-2">
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-medium text-muted-foreground">
              NumberField · 授权天数步进器
            </span>
            <NumberField value={daysVal} onValueChange={setDaysVal} min={1} max={30}>
              <NumberFieldGroup>
                <NumberFieldDecrement />
                <NumberFieldInput />
                <NumberFieldIncrement />
              </NumberFieldGroup>
            </NumberField>
            <span className="text-xs text-muted-foreground">当前设置：{daysVal ?? 0} 天内有效</span>
          </div>

          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-medium text-muted-foreground">
              InputOTP · 跨设备 6 位配对码
            </span>
            <InputOTP maxLength={6} value={otpVal} onValueChange={setOtpVal}>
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
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              当前输入：{otpVal || "未输入"}
            </span>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-dialog") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Dialog.Root>
            <Dialog.Trigger render={<Button variant="primary">标准对话框 Dialog</Button>} />
            <Dialog.Portal>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>新建个人空间</Dialog.Title>
                  <Dialog.Description>独立存放此主题的动态笔记、附件与权限边界。</Dialog.Description>
                </Dialog.Header>
                <Dialog.Body>
                  <Field.Root>
                    <Field.Label>空间名称</Field.Label>
                    <Input defaultValue="秋日阅读与书评" />
                  </Field.Root>
                </Dialog.Body>
                <Dialog.Footer>
                  <Dialog.Close render={<Button variant="secondary">取消</Button>} />
                  <Dialog.Close render={<Button variant="accent">创建空间</Button>} />
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>

          <AlertDialog.Root>
            <AlertDialog.Trigger render={<Button variant="danger-ghost">危险确认 AlertDialog</Button>} />
            <AlertDialog.Portal>
              <AlertDialog.Content>
                <AlertDialog.Eyebrow tone="danger">立即生效 · 无法撤回</AlertDialog.Eyebrow>
                <AlertDialog.Title>彻底遗忘「2025 体检记录」？</AlertDialog.Title>
                <AlertDialog.Description>
                  确认后将立即清除本地加密索引与全部摘要，初始焦点默认锁定在安全取消按钮。
                </AlertDialog.Description>
                <AlertDialog.Footer>
                  <AlertDialog.Cancel render={<Button variant="secondary">取消</Button>} />
                  <AlertDialog.Action render={<Button variant="danger">确认彻底遗忘</Button>} />
                </AlertDialog.Footer>
              </AlertDialog.Content>
            </AlertDialog.Portal>
          </AlertDialog.Root>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-sheet-drawer") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Sheet>
            <SheetTrigger render={<Button variant="primary">右侧滑出 Sheet</Button>} />
            <SheetPopup side="right">
              <SheetHeader>
                <SheetTitle>文档属性与本地历史</SheetTitle>
                <SheetDescription>查看当前动态笔记的保存时间、来源与加密校验状态。</SheetDescription>
              </SheetHeader>
              <SheetPanel>
                <div className="flex flex-col gap-3 text-sm text-muted-foreground">
                  <div className="flex justify-between">
                    <span>所属空间</span>
                    <span className="font-medium text-foreground">个人阅读</span>
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span>最后保存</span>
                    <span className="font-mono text-xs text-foreground">2026-12-26 09:42</span>
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span>校验状态</span>
                    <Badge variant="soft" tone="success">
                      本机已校验
                    </Badge>
                  </div>
                </div>
              </SheetPanel>
              <SheetFooter>
                <Button variant="secondary" size="sm">
                  导出 Markdown
                </Button>
              </SheetFooter>
            </SheetPopup>
          </Sheet>

          <Drawer>
            <DrawerTrigger render={<Button variant="secondary">手势抽屉 Drawer</Button>} />
            <DrawerPopup>
              <DrawerHeader>
                <DrawerTitle>快速归档至个人空间</DrawerTitle>
                <DrawerDescription>移动端与触控屏支持直接向下轻扫关闭。</DrawerDescription>
              </DrawerHeader>
              <DrawerPanel>
                <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                  <div className="rounded-lg bg-surface-app px-3 py-2 text-foreground">旅行规划</div>
                  <div className="rounded-lg px-3 py-2">周度复盘</div>
                  <div className="rounded-lg px-3 py-2">学习资料</div>
                </div>
              </DrawerPanel>
              <DrawerFooter>
                <Button variant="accent" size="sm">
                  确认归档
                </Button>
              </DrawerFooter>
            </DrawerPopup>
          </Drawer>
        </div>
      </AtomicDocStage>
    );
  }

  return (
    <AtomicDocStage
      category={meta.groupLabel}
      title={meta.title}
      subtitle={meta.subtitle}
      summary={meta.summary}
      doc={doc}
      theme={theme}
    >
      <div className="flex flex-wrap items-center justify-center gap-4">
        <Popover.Root>
          <Popover.Trigger render={<Button variant="secondary">打开锚点浮层 Popover</Button>} />
          <Popover.Portal>
            <Popover.Content size="sm">
              <Popover.Title>引用原文摘录</Popover.Title>
              <Popover.Description className="mt-1">
                岚山竹林建议清晨 07:30 前抵达，避开人流后可沿渡月桥步行至天龙寺。
              </Popover.Description>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <HoverCard>
          <HoverCardTrigger
            delay={150}
            render={<Button variant="ghost">悬停预览文档 HoverCard</Button>}
          />
          <HoverCardContent className="w-72 p-4">
            <div className="text-sm font-semibold text-foreground">京都秋季 5 日行程清单</div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              包含每日步行路线、交通票券对比与餐宿预算表，悬停 150ms 后平滑浮现。
            </p>
          </HoverCardContent>
        </HoverCard>
      </div>
    </AtomicDocStage>
  );
}
