import { Accordion, AccordionItem, AccordionPanel, AccordionTrigger } from "./accordion.tsx";
export function DefaultAccordion() {
  return (
    <Accordion>
      <AccordionItem value="a">
        <AccordionTrigger>本地优先存储机制</AccordionTrigger>
        <AccordionPanel>所有个人笔记与索引均保存在本机加密容器内。</AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}
