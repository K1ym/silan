import { CollectionTag, CollectionView } from "./CollectionView.tsx";

export function DefaultCollectionView() {
  return (
    <CollectionView
      title="个人知识与资料合集"
      groups={[
        { id: "article", label: "文章", tone: "sage" },
        { id: "book", label: "书籍", tone: "amber" },
        { id: "course", label: "课程", tone: "mist" },
      ]}
      items={[
        {
          id: "ex-1",
          title: "慢思考与长期主义写作指南",
          topic: "个人表达",
          groupId: "article",
          creator: "林清玄",
          status: "done",
        },
        {
          id: "ex-2",
          title: "掌控习惯",
          topic: "效率与复盘",
          groupId: "book",
          creator: "James Clear",
          status: "todo",
        },
      ]}
    />
  );
}

export function DefaultCollectionTag() {
  return <CollectionTag tone="sage">文章</CollectionTag>;
}
