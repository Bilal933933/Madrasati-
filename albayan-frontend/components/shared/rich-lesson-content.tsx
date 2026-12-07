import type { TiptapDoc, TiptapInlineNode, TiptapListNode } from "@/features/lesson-engine/engine/tiptap-types";
import { DiagramBlock } from "@/features/ai-tutor/components/diagram-block";

/**
 * يعرض مستند TipTap (JSON) كفقرة واحدة متصلة داخل بطاقة واحدة:
 * نص المفهوم ← أمثلة/خطوات ← تنبيه ← مخطط، بلا صناديق متراصة ولا ترويسات مكررة.
 * React خالص بلا dangerouslySetInnerHTML — المحتوى نص آمن من الباك.
 */
export function RichLessonContent({
  doc,
  className,
  frame = true,
}: {
  doc: TiptapDoc | null;
  className?: string;
  /** إطار البطاقة — يُطفأ عندما يكون المستند داخل إطار جاهز (مثل بطاقة المحرر). */
  frame?: boolean;
}) {
  const content = doc?.content ?? [];
  if (content.length === 0) {
    return <p className={className ?? ""}>لا يوجد محتوى في هذه الفقرة.</p>;
  }
  return (
    <div
      className={
        frame
          ? `rounded-2xl border border-border/70 bg-muted/25 px-5 py-5 sm:px-6 sm:py-6 ${className ?? ""}`
          : className ?? ""
      }
    >
      <RichBlockList>
        {content.map((node, index) => (
          <RichBlockRenderer key={index} node={node} lead={index === 0 && node.type === "paragraph"} />
        ))}
      </RichBlockList>
    </div>
  );
}

function RichBlockList({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-5">{children}</div>;
}

/**
 * يقسم عقدًا نصية إلى مجموعات جُمل عند علامات الوقف، مع الحفاظ على العلامات.
 * العرض فقط: النص لا يتغير، لكن كل جملة تقف على سطرها فيسهل مسح البطاقة.
 */
const SENTENCE_END = /([.!؟…]+["»”]?)(\s+|$)/;

function splitSentenceRuns(content?: TiptapInlineNode[]): TiptapInlineNode[][] {
  if (!content?.length) {
    return [];
  }
  const groups: TiptapInlineNode[][] = [];
  let current: TiptapInlineNode[] = [];

  const flush = () => {
    const hasText = current.some((node) =>
      node.type === "text" ? node.text?.trim() : node.type === "hardBreak"
    );
    if (hasText) {
      groups.push(current);
    }
    current = [];
  };

  for (const node of content) {
    if (node.type !== "text") {
      current.push(node);
      continue;
    }
    let rest = node.text ?? "";
    while (rest.length > 0) {
      const match = rest.match(SENTENCE_END);
      if (!match || match.index === undefined) {
        current.push({ ...node, text: rest });
        break;
      }
      const end = match.index + match[1].length;
      current.push({ ...node, text: rest.slice(0, end) });
      rest = rest.slice(end).replace(/^\s+/, "");
      flush();
    }
  }
  flush();
  return groups;
}

function RichBlockRenderer({
  node,
  lead = false,
}: {
  node: NonNullable<TiptapDoc["content"]>[number];
  /** مدخل الفقرة (أول نص): أوضح وأثقل قليلًا من التفصيل. */
  lead?: boolean;
}) {
  switch (node.type) {
    case "paragraph": {
      const sentences = splitSentenceRuns(node.content);
      const leadClass = "text-[1.1rem] font-medium leading-[1.75] text-foreground text-pretty";
      const bodyClass = "text-[0.99rem] leading-[1.75] text-foreground/85 text-pretty";
      if (sentences.length <= 1) {
        return (
          <p className={lead ? leadClass : bodyClass}>
            <InlineContent content={node.content} />
          </p>
        );
      }
      return (
        <div className="flex flex-col gap-2.5">
          {sentences.map((sentence, index) => (
            <p key={index} className={index === 0 && lead ? leadClass : bodyClass}>
              <InlineContent content={sentence} />
            </p>
          ))}
        </div>
      );
    }
    case "heading":
      return (
        <h3 className="mt-2 text-[1.02rem] font-extrabold leading-snug text-primary">
          <InlineContent content={node.content} />
        </h3>
      );
    case "bulletList":
    case "orderedList":
      return <ListBlock node={node} />;
    case "blockquote":
      return (
        <aside className="rounded-xl border-s-[3px] border-primary/60 bg-primary/[0.06] px-4 py-3">
          <BlockquoteBody content={node.content} />
        </aside>
      );
    case "hardBreak":
      return <span aria-hidden className="block h-1" />;
    case "diagram":
      return (
        <figure className="rounded-xl border border-border/60 bg-card px-3 py-4">
          <DiagramBlock code={node.attrs?.content ?? ""} />
        </figure>
      );
    default:
      return null;
  }
}

function ListBlock({ node }: { node: TiptapListNode }) {
  const ordered = node.type === "orderedList";
  const ListTag = ordered ? "ol" : "ul";
  return (
    <ListTag className="flex flex-col divide-y divide-border/40">
      {node.content?.map((item, index) => (
        <li key={index} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
          {ordered ? (
            <span
              aria-hidden
              className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary"
            >
              {index + 1}
            </span>
          ) : (
            <span aria-hidden className="mt-[0.6rem] size-1.5 shrink-0 rounded-full bg-primary/70" />
          )}
          <span className="flex-1 text-[0.97rem] leading-[1.8] text-foreground/90 text-pretty [&_strong]:font-bold [&_strong]:text-primary">
            <InlineContent content={item.content} />
          </span>
        </li>
      ))}
    </ListTag>
  );
}

function InlineContent({ content }: { content?: TiptapInlineNode[] }) {
  if (!content) {
    return null;
  }
  return (
    <>
      {content.map((run, index) => {
        if (run.type === "hardBreak") {
          return <br key={index} />;
        }
        if (run.type === "paragraph") {
          return <InlineContent key={index} content={run.content} />;
        }
        if (run.type !== "text") {
          return null;
        }
        const marks = run.marks ?? [];
        let inner: React.ReactNode = run.text ?? "";
        if (marks.some((m) => m.type === "bold")) {
          inner = <strong className="font-semibold text-foreground">{inner}</strong>;
        }
        if (marks.some((m) => m.type === "italic")) {
          inner = <em>{inner}</em>;
        }
        if (marks.some((m) => m.type === "strike")) {
          inner = <del>{inner}</del>;
        }
        return <span key={index}>{inner}</span>;
      })}
    </>
  );
}

/** محتوى blockquote عقد متداخلة (فقرات/نصوص) — يُعرض سطرًا بسطر. */
function BlockquoteBody({ content }: { content?: TiptapInlineNode[] }) {
  if (!content || content.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1.5 text-[0.97rem] leading-[1.8] text-foreground/90">
      {content.map((child, index) => {
        if (child.type === "hardBreak") {
          return <br key={index} />;
        }
        if (child.type === "text") {
          return <InlineContent key={index} content={[child]} />;
        }
        if (child.type === "paragraph") {
          return (
            <p key={index}>
              <InlineContent content={child.content} />
            </p>
          );
        }
        return null;
      })}
    </div>
  );
}
