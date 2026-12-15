import { createCn } from "cn/config";

/**
 * clsx and tailwind-merge in one, told about Margin's own type sizes (index.css @theme), so
 * `text-ui` reads as a size and never knocks out a colour such as `text-muted-foreground`.
 */
export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [
        { text: ["caption", "ui", "entry", "body", "lede", "chapter", "title", "folio"] },
      ],
    },
  },
});
