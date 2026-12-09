    const Core = window.SabotageStackCore;
    const { WIDTH, HEIGHT, BLOCK_H, BASELINE, PALETTE } = Core;
    // The page's view of the Sabotage catalogue: wording only, with the solo guide text.
    const SABOTAGES = Object.freeze(Core.SABOTAGE_CATALOGUE.map(({ id, name, category, caption, hint, short }) =>
      Object.freeze({ id, name, category, caption, effect: Core.sabotageRules(id), hint, short })));
    const SABOTAGE_BY_ID = new Map(SABOTAGES.map(item => [item.id, item]));
