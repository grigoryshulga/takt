import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { LocalDdicCard } from "./ObjectDefinitionView";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const TABL_TRANSP_XML = `<abapGit version="v1.0.0">
  <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
    <asx:values>
      <DD02V>
        <TABNAME>ZTAKT_ORD_HDR</TABNAME>
        <TABCLASS>TRANSP</TABCLASS>
        <CONTFLAG>A</CONTFLAG>
        <DDTEXT>Order header table</DDTEXT>
      </DD02V>
      <DD03P_TABLE>
        <DD03P>
          <FIELDNAME>ORDER_ID</FIELDNAME>
          <KEYFLAG>X</KEYFLAG>
          <ROLLNAME>ZDE_ORDER_ID</ROLLNAME>
          <DATATYPE>CHAR</DATATYPE>
          <LENG>000016</LENG>
          <DDTEXT>Sales order identifier</DDTEXT>
        </DD03P>
        <DD03P>
          <FIELDNAME>STATUS</FIELDNAME>
          <ROLLNAME>ZDE_ORDER_STATUS</ROLLNAME>
          <DATATYPE>CHAR</DATATYPE>
          <LENG>000002</LENG>
          <DDTEXT>Order processing status</DDTEXT>
        </DD03P>
      </DD03P_TABLE>
    </asx:values>
  </asx:abap>
</abapGit>`;

const TABL_STRUCT_XML = `<abapGit version="v1.0.0">
  <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
    <asx:values>
      <DD02V>
        <TABNAME>ZST_ORDER_ITEM</TABNAME>
        <TABCLASS>INTTAB</TABCLASS>
        <DDTEXT>Order item structure</DDTEXT>
      </DD02V>
      <DD03P_TABLE>
        <DD03P>
          <FIELDNAME>ITEM_NO</FIELDNAME>
          <ROLLNAME>POSNR</ROLLNAME>
          <DATATYPE>NUMC</DATATYPE>
          <LENG>000006</LENG>
        </DD03P>
      </DD03P_TABLE>
    </asx:values>
  </asx:abap>
</abapGit>`;

const DTEL_XML = `<abapGit version="v1.0.0">
  <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
    <asx:values>
      <DD04V>
        <ROLLNAME>ZDE_ORDER_STATUS</ROLLNAME>
        <DOMNAME>ZDO_ORDER_STATUS</DOMNAME>
        <DATATYPE>CHAR</DATATYPE>
        <LENG>000002</LENG>
        <SCRTEXT_M>Order Status</SCRTEXT_M>
      </DD04V>
    </asx:values>
  </asx:abap>
</abapGit>`;

const DOMA_XML = `<abapGit version="v1.0.0">
  <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
    <asx:values>
      <DD01V>
        <DOMNAME>ZDO_ORDER_STATUS</DOMNAME>
        <DATATYPE>CHAR</DATATYPE>
        <LENG>000002</LENG>
        <ENTITYTAB>ZTAKT_ORD_STAT</ENTITYTAB>
      </DD01V>
      <DD07V_TAB>
        <DD07V><DOMVALUE_L>01</DOMVALUE_L><DDTEXT>Draft</DDTEXT></DD07V>
        <DD07V><DOMVALUE_L>02</DOMVALUE_L><DDTEXT>Approved</DDTEXT></DD07V>
      </DD07V_TAB>
    </asx:values>
  </asx:abap>
</abapGit>`;

describe("LocalDdicCard", () => {
  it("renders transparent TABL card with key glyph, unified header, inline tabs search/columns, resize handles, SE16 button, and clean env", () => {
    const html = renderToStaticMarkup(
      <LocalDdicCard
        env="DEV"
        filePath="src/ztakt_ord_hdr.tabl.xml"
        packageName="ZTAKT_CORE"
        xml={TABL_TRANSP_XML}
      />,
    );

    expect(html).toContain('data-slot="local-ddic-card"');
    expect(html).toContain('data-ddic-kind="TABL"');
    expect(html.match(/data-surface-subheader/g)).toHaveLength(1);
    expect(html).toContain('data-slot="local-ddic-tabs-row"');
    expect(html).toContain('aria-label="Поиск по полям"');
    expect(html).toContain('data-slot="columns-popover-trigger"');
    expect(html).toContain("Колонки");
    expect(html).toContain('data-slot="column-resize-handle"');
    expect(html).toContain('data-slot="sap-key-glyph"');
    expect(html).toContain('data-key-field="true"');
    expect(html).not.toContain(">PK<");
    expect(html).toContain("ZTAKT_ORD_HDR");
    expect(html).toContain("Локальный worktree");
    expect(html).toContain("DEV");
    expect(html).toContain('data-slot="local-ddic-se16-button"');
    expect(html).toContain("SE16");
    expect(html).toContain('data-slot="local-ddic-xml-toggle"');
    expect(html).toContain("Прозрачная таблица");
    expect(html).toContain("Класс поставки A");
    expect(html).toContain("Пакет ZTAKT_CORE");
    expect(html).toContain('data-ddic-link="DTEL:ZDE_ORDER_STATUS"');
    expect(html).not.toMatch(/\b100\b|\b800\b|border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("hides SE16 button for INTTAB structures", () => {
    const html = renderToStaticMarkup(
      <LocalDdicCard filePath="src/zst_order_item.tabl.xml" xml={TABL_STRUCT_XML} />,
    );

    expect(html).toContain("ZST_ORDER_ITEM");
    expect(html).toContain("Структура");
    expect(html).not.toContain('data-slot="local-ddic-se16-button"');
  });

  it("renders DTEL with linked DOMA fixed values from relatedFiles and DOMA with value table", () => {
    const dtelHtml = renderToStaticMarkup(
      <LocalDdicCard
        filePath="src/zde_order_status.dtel.xml"
        relatedFiles={{ "zdo_order_status.doma.xml": DOMA_XML }}
        xml={DTEL_XML}
      />,
    );

    expect(dtelHtml).toContain("ZDE_ORDER_STATUS");
    expect(dtelHtml).toContain('data-ddic-link="DOMA:ZDO_ORDER_STATUS"');
    expect(dtelHtml).toContain("Draft");
    expect(dtelHtml).toContain("Approved");

    const domaHtml = renderToStaticMarkup(
      <LocalDdicCard filePath="src/zdo_order_status.doma.xml" xml={DOMA_XML} />,
    );
    expect(domaHtml).toContain("ZDO_ORDER_STATUS");
    expect(domaHtml).toContain('data-ddic-link="TABL:ZTAKT_ORD_STAT"');
    expect(domaHtml).toContain("Draft");
  });
});
