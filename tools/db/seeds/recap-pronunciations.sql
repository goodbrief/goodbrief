-- Generic global ISO currency and SI unit defaults for recap speech normalization.
-- Applied automatically by tools/db/roles.sql on fresh databases and by
-- tools/db/migrations/recap-audio-formats.up.sql on upgrades.
INSERT INTO public.recap_pronunciations (user_id, token, spoken, category) VALUES
    (NULL, '$', 'dollars', 'currency'),
    (NULL, 'US$', 'U S dollars', 'currency'),
    (NULL, 'USD', 'U S dollars', 'currency'),
    (NULL, '€', 'euros', 'currency'),
    (NULL, 'EUR', 'euros', 'currency'),
    (NULL, '£', 'pounds', 'currency'),
    (NULL, 'GBP', 'pounds', 'currency'),
    (NULL, 'CHF', 'Swiss francs', 'currency'),
    (NULL, 'A$', 'Australian dollars', 'currency'),
    (NULL, 'AUD', 'Australian dollars', 'currency'),
    (NULL, 'C$', 'Canadian dollars', 'currency'),
    (NULL, 'CAD', 'Canadian dollars', 'currency'),
    (NULL, 'JPY', 'Japanese yen', 'currency'),
    (NULL, 'INR', 'Indian rupees', 'currency'),
    (NULL, '₹', 'Indian rupees', 'currency'),
    (NULL, 'CNY', 'Chinese yuan', 'currency'),
    (NULL, 'HKD', 'Hong Kong dollars', 'currency'),
    (NULL, 'SGD', 'Singapore dollars', 'currency'),
    (NULL, 'GW', 'gigawatts', 'unit'),
    (NULL, 'GWh', 'gigawatt hours', 'unit'),
    (NULL, 'GWp', 'gigawatts peak', 'unit'),
    (NULL, 'MW', 'megawatts', 'unit'),
    (NULL, 'MWh', 'megawatt hours', 'unit'),
    (NULL, 'MWp', 'megawatts peak', 'unit'),
    (NULL, 'kW', 'kilowatts', 'unit'),
    (NULL, 'kWh', 'kilowatt hours', 'unit'),
    (NULL, 'TWh', 'terawatt hours', 'unit'),
    (NULL, 'kg', 'kilograms', 'unit'),
    (NULL, 'km', 'kilometers', 'unit')
ON CONFLICT (token) WHERE user_id IS NULL DO NOTHING;
