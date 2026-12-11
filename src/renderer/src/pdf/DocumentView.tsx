import type { CustomerDocument, DocParty } from '@shared/documents'

function Party({ label, party }: { label: string; party: DocParty }) {
  return (
    <div className="inkdoc-party">
      <h3>{label}</h3>
      <div className="inkdoc-strong">{party.name}</div>
      {party.lines.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
      {party.contact.length > 0 && (
        <div className="inkdoc-gap">
          {party.contact.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Column widths shared by the items table and the garment order tables. */
function ItemCols() {
  return (
    <colgroup>
      <col />
      <col className="inkdoc-col-qty" />
      <col className="inkdoc-col-price" />
      <col className="inkdoc-col-amount" />
    </colgroup>
  )
}

/**
 * The printable document. Rendered both in the hidden PDF window and in the in-app preview.
 * The page is full width (the PDF has no left/right margins) so the items header bar can run
 * edge to edge; content is padded by --doc-pad instead. The masthead sits in the thead of an
 * outer frame table and the column headings in the thead of the items table, so both repeat at
 * the top of every printed page.
 */
export function DocumentView({ doc }: { doc: CustomerDocument }) {
  const items = doc.items ?? []
  const hasRows = doc.lines.length > 0 || items.length > 0 || doc.fees.length > 0
  return (
    <div className={`inkdoc inkdoc--${doc.type}`} style={{ ['--doc-accent' as string]: doc.accent, ['--doc-accent-fg' as string]: doc.accent_fg ?? '#ffffff' }}>
      {doc.stamp && <div className="inkdoc-stamp">{doc.stamp}</div>}
      <table className="inkdoc-frame">
        <thead>
          <tr>
            <td>
              <header className="inkdoc-head">
                <div className="inkdoc-logo-wrap">{doc.shop.logo_url && <img className="inkdoc-logo" src={doc.shop.logo_url} alt="" />}</div>
                <div className="inkdoc-business">
                  <h1>{doc.title}</h1>
                  <div className="inkdoc-strong">{doc.shop.name}</div>
                  {doc.shop.address.map((l) => (
                    <div key={l}>{l}</div>
                  ))}
                  {doc.shop.contact.length > 0 && (
                    <div className="inkdoc-gap">
                      {doc.shop.contact.map((l) => (
                        <div key={l}>{l}</div>
                      ))}
                    </div>
                  )}
                </div>
              </header>
            </td>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <section className="inkdoc-parties">
                <div className="inkdoc-partylist">
                  {doc.bill_to && <Party label={doc.bill_to_label} party={doc.bill_to} />}
                  {doc.ship_to && <Party label="Ship to" party={doc.ship_to} />}
                  {doc.job_name && (
                    <div className="inkdoc-party">
                      <h3>Job</h3>
                      <div className="inkdoc-strong">{doc.job_name}</div>
                    </div>
                  )}
                </div>
                <table className="inkdoc-meta">
                  <tbody>
                    {doc.meta.map((m) => (
                      <tr key={m.label}>
                        <th>{m.label}:</th>
                        <td>{m.value}</td>
                      </tr>
                    ))}
                    {doc.meta_total && (
                      <tr className="inkdoc-meta-total">
                        <th>{doc.meta_total.label}:</th>
                        <td>{doc.meta_total.value}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </section>

              {doc.receipt && <h2 className="inkdoc-receipt">{doc.receipt.heading}</h2>}

              {doc.order && (
                <section className="inkdoc-order">
                  {doc.order.groups.map((g) => (
                    <table key={g.supplier} className="inkdoc-items">
                      <thead>
                        <tr>
                          <th colSpan={2}>{g.supplier}</th>
                          {doc.order!.size_columns.map((c) => (
                            <th key={c} className="center">
                              {c}
                            </th>
                          ))}
                          <th className="num">Total</th>
                          {doc.order!.show_cost && <th className="num">Est. cost</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {g.rows.map((r, i) => (
                          <tr key={i}>
                            <td className="inkdoc-strong">{r.style}</td>
                            <td>{r.color}</td>
                            {r.sizes.map((q, j) => (
                              <td key={j} className="center">
                                {q}
                              </td>
                            ))}
                            <td className="num inkdoc-strong">{r.total}</td>
                            {doc.order!.show_cost && <td className="num">{r.cost}</td>}
                          </tr>
                        ))}
                        <tr className="inkdoc-last">
                          <td colSpan={2 + doc.order!.size_columns.length} className="num inkdoc-strong">
                            {g.supplier} total
                          </td>
                          <td className="num inkdoc-strong">{g.total}</td>
                          {doc.order!.show_cost && <td className="num inkdoc-strong">{g.cost}</td>}
                        </tr>
                      </tbody>
                    </table>
                  ))}
                  <div className="inkdoc-block">
                    <h3>Jobs included</h3>
                    <ul className="inkdoc-jobs">
                      {doc.order.jobs.map((j) => (
                        <li key={j}>{j}</li>
                      ))}
                    </ul>
                  </div>
                </section>
              )}

              {hasRows && (
                <table className="inkdoc-items">
                  <ItemCols />
                  <thead>
                    <tr>
                      <th>Items</th>
                      <th className="center">Quantity</th>
                      <th className="num">Price</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.lines.map((l, i) => (
                      <tr key={i} className="inkdoc-row inkdoc-line">
                        <td>
                          <div className="inkdoc-strong">
                            {l.title}
                            {l.color && <> · {l.color}</>}
                          </div>
                          {l.description && <div>{l.description}</div>}
                          {l.sizes && <div className="inkdoc-sizes">Sizes: {l.sizes}</div>}
                          {l.imprints.map((x) => (
                            <div key={x}>{x}</div>
                          ))}
                        </td>
                        <td className="center">{l.qty}</td>
                        <td className="num">
                          {l.unit_prices.map((u) => (
                            <div key={u}>{u}</div>
                          ))}
                        </td>
                        <td className="num">{l.total}</td>
                      </tr>
                    ))}
                    {items.map((x, i) => (
                      <tr key={`item-${i}`} className="inkdoc-row inkdoc-item">
                        <td>
                          <div className="inkdoc-strong">{x.name}</div>
                          {x.description && <div>{x.description}</div>}
                          {x.decoration && <div>{x.decoration}</div>}
                        </td>
                        <td className="center">{x.qty}</td>
                        <td className="num">{x.unit_price}</td>
                        <td className="num">{x.total}</td>
                      </tr>
                    ))}
                    {doc.fees.map((f, i) => (
                      <tr key={`fee-${i}`} className="inkdoc-row inkdoc-fee">
                        <td>
                          <div className="inkdoc-strong">{f.name}</div>
                        </td>
                        <td className="center">{f.qty}</td>
                        <td className="num">{f.unit_price}</td>
                        <td className="num">{f.amount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {doc.type !== 'garment_order' && (
                <section className="inkdoc-summary">
                  <div className="inkdoc-notes">
                    {doc.notes && (
                      <>
                        <h3>Notes</h3>
                        <p>{doc.notes}</p>
                      </>
                    )}
                  </div>
                  <table className="inkdoc-totals">
                    <tbody>
                      {doc.totals.map((t) => (
                        <tr key={t.label} className={t.strong ? 'inkdoc-total' : t.muted ? 'inkdoc-muted' : ''}>
                          <th>{t.label}:</th>
                          <td className="num">{t.amount}</td>
                        </tr>
                      ))}
                      {doc.due && (
                        <tr className={`inkdoc-due${doc.totals.length ? ' inkdoc-due-ruled' : ''}`}>
                          <th>{doc.due.label}:</th>
                          <td className="num">{doc.due.amount}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </section>
              )}
              {doc.type === 'garment_order' && doc.notes && <p className="inkdoc-muted inkdoc-block">{doc.notes}</p>}

              {doc.how_to_pay && (
                <section className="inkdoc-block inkdoc-howtopay">
                  <h3>How to pay</h3>
                  <p>{doc.how_to_pay}</p>
                </section>
              )}

              {doc.images.length > 0 && (
                <section className="inkdoc-block inkdoc-images">
                  {/* Rows of two that never split; the heading travels with the first row. */}
                  {Array.from({ length: Math.ceil(doc.images.length / 2) }, (_, r) => (
                    <div key={r} className="inkdoc-imgrow">
                      {r === 0 && <h3>Mockups</h3>}
                      <div className="inkdoc-grid">
                        {doc.images.slice(r * 2, r * 2 + 2).map((img, i) => (
                          <figure key={i}>
                            <img src={img.url} alt={img.caption} />
                            {img.caption && <figcaption>{img.caption}</figcaption>}
                          </figure>
                        ))}
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {(doc.terms || doc.signature) && (
                <section className="inkdoc-block inkdoc-terms">
                  {doc.terms && (
                    <>
                      <h3>Terms &amp; conditions</h3>
                      <p>{doc.terms}</p>
                    </>
                  )}
                  {doc.signature && (
                    <div className="inkdoc-sign">
                      <div>
                        <span />
                        Approved by (signature)
                      </div>
                      <div>
                        <span />
                        Printed name
                      </div>
                      <div className="inkdoc-sign-date">
                        <span />
                        Date
                      </div>
                    </div>
                  )}
                </section>
              )}
              {doc.footer && <footer className="inkdoc-footer">{doc.footer}</footer>}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
