CREATE TABLE "areas" (
	"id" serial PRIMARY KEY NOT NULL,
	"city_id" integer NOT NULL,
	"name" varchar(160) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"company_id" integer,
	"branch_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "areas_city_name_uq" UNIQUE("city_id","name")
);
--> statement-breakpoint
CREATE TABLE "cities" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(120) NOT NULL,
	"province" varchar(60),
	"active" boolean DEFAULT true NOT NULL,
	"company_id" integer,
	"branch_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cities_company_name_uq" UNIQUE("company_id","name")
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "name_urdu" varchar(200);--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "name_urdu" varchar(200);--> statement-breakpoint
ALTER TABLE "recovery_entries" ADD COLUMN "promise_id" integer;--> statement-breakpoint
ALTER TABLE "salesmen" ADD COLUMN "joining_date" date;--> statement-breakpoint
ALTER TABLE "salesmen" ADD COLUMN "left_date" date;--> statement-breakpoint
ALTER TABLE "salesmen" ADD COLUMN "left_reason" varchar(200);--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_city_id_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."cities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cities" ADD CONSTRAINT "cities_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cities" ADD CONSTRAINT "cities_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "areas_city_idx" ON "areas" USING btree ("city_id");--> statement-breakpoint
CREATE INDEX "cities_company_idx" ON "cities" USING btree ("company_id");--> statement-breakpoint
ALTER TABLE "recovery_entries" ADD CONSTRAINT "recovery_entries_promise_id_payment_promises_id_fk" FOREIGN KEY ("promise_id") REFERENCES "public"."payment_promises"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Preloaded Pakistan geography (idempotent, per-company): cities + major areas.

--> statement-breakpoint
INSERT INTO "cities" ("name","province","active","company_id","branch_id")
SELECT v."name", v."province", true, co."id", NULL FROM "companies" co, (VALUES ('Karachi','Sindh'),
('Lahore','Punjab'),
('Islamabad','Islamabad'),
('Rawalpindi','Punjab'),
('Faisalabad','Punjab'),
('Multan','Punjab'),
('Peshawar','Khyber Pakhtunkhwa'),
('Quetta','Balochistan'),
('Hyderabad','Sindh'),
('Sialkot','Punjab'),
('Gujranwala','Punjab'),
('Bahawalpur','Punjab'),
('Sargodha','Punjab'),
('Sukkur','Sindh'),
('Larkana','Sindh'),
('Sheikhupura','Punjab'),
('Jhang','Punjab'),
('Rahim Yar Khan','Punjab'),
('Gujrat','Punjab'),
('Kasur','Punjab'),
('Mardan','Khyber Pakhtunkhwa'),
('Mingora','Khyber Pakhtunkhwa'),
('Dera Ismail Khan','Khyber Pakhtunkhwa'),
('Sahiwal','Punjab'),
('Okara','Punjab'),
('Chakwal','Punjab'),
('Jhelum','Punjab'),
('Abbottabad','Khyber Pakhtunkhwa'),
('Haripur','Khyber Pakhtunkhwa'),
('Kohat','Khyber Pakhtunkhwa'),
('Bannu','Khyber Pakhtunkhwa'),
('Muzaffarabad','Azad Kashmir'),
('Gilgit','Gilgit-Baltistan'),
('Khuzdar','Balochistan'),
('Turbat','Balochistan'),
('Gwadar','Balochistan'),
('Chaman','Balochistan'),
('Mirpur Khas','Sindh'),
('Shaheed Benazirabad','Sindh'),
('Jacobabad','Sindh'),
('Shikarpur','Sindh'),
('Khairpur','Sindh'),
('Dadu','Sindh'),
('Badin','Sindh'),
('Thatta','Sindh'),
('Ghotki','Sindh'),
('Dera Ghazi Khan','Punjab'),
('Muzaffargarh','Punjab'),
('Layyah','Punjab'),
('Bhakkar','Punjab'),
('Mianwali','Punjab'),
('Khushab','Punjab'),
('Mandi Bahauddin','Punjab'),
('Hafizabad','Punjab'),
('Toba Tek Singh','Punjab'),
('Vehari','Punjab'),
('Pakpattan','Punjab'),
('Bahawalnagar','Punjab'),
('Khanewal','Punjab'),
('Lodhran','Punjab'),
('Rajanpur','Punjab'),
('Kot Adu','Punjab'),
('Murree','Punjab'),
('Nowshera','Khyber Pakhtunkhwa'),
('Swabi','Khyber Pakhtunkhwa'),
('Charsadda','Khyber Pakhtunkhwa'),
('Mansehra','Khyber Pakhtunkhwa'),
('Chitral','Khyber Pakhtunkhwa'),
('Loralai','Balochistan'),
('Zhob','Balochistan'),
('Uthal','Balochistan'),
('Skardu','Gilgit-Baltistan'),
('Hunza','Gilgit-Baltistan'),
('Mirpur','Azad Kashmir'),
('Kotli','Azad Kashmir'),
('Rawalakot','Azad Kashmir')) AS v("name","province")
ON CONFLICT ("company_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('DHA'), ('Gulberg'), ('Model Town'), ('Johar Town'), ('Township'), ('Wapda Town'), ('Valencia Town'), ('Bahria Town'), ('Iqbal Town'), ('Sabzazar'), ('Shadman'), ('Garden Town'), ('Faisal Town'), ('Ichhra'), ('Mozang'), ('Anarkali'), ('Gulshan-e-Ravi'), ('Samanabad'), ('Walled City'), ('Mughalpura'), ('Tajpura'), ('Harbanspura'), ('Cantt'), ('Ferozepur Road'), ('Multan Road')) AS v("name")
WHERE c."name" = 'Lahore'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Clifton'), ('DHA'), ('PECHS'), ('Gulshan-e-Iqbal'), ('North Nazimabad'), ('Nazimabad'), ('Korangi'), ('Malir'), ('Saddar'), ('Bahadurabad'), ('Tariq Road'), ('Boat Basin'), ('F.B. Area'), ('Liaquatabad'), ('Orangi Town'), ('Scheme 33'), ('Gulistan-e-Johar'), ('Shah Faisal Colony'), ('Landhi'), ('Kemari'), ('Baldia Town'), ('S.I.T.E.'), ('North Karachi')) AS v("name")
WHERE c."name" = 'Karachi'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Model Town'), ('Satellite Town'), ('Citi Housing Society'), ('DC Colony'), ('Peoples Colony'), ('Kashmir Road'), ('G.T. Road'), ('Chand Da Qila'), ('Eminabad'), ('Rahwali'), ('Qila Didar Singh'), ('Wahndo')) AS v("name")
WHERE c."name" = 'Gujranwala'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('F-6'), ('F-7'), ('F-8'), ('F-10'), ('F-11'), ('G-6'), ('G-7'), ('G-8'), ('G-9'), ('G-10'), ('G-11'), ('H-8'), ('H-9'), ('H-10'), ('H-11'), ('I-8'), ('I-9'), ('I-10'), ('Blue Area'), ('Bahria Enclave'), ('DHA Phase-II'), ('Bani Gala'), ('E-7'), ('E-11'), ('F-17')) AS v("name")
WHERE c."name" = 'Islamabad'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Saddar'), ('Satellite Town'), ('Bahria Town'), ('DHA'), ('Cantt'), ('Raja Bazaar'), ('Chaklala Scheme-III'), ('Tench Bhatta'), ('Adiala Road'), ('Murree Road'), ('Westridge'), ('Morgah'), ('Chakri Road'), ('Sawan Garden')) AS v("name")
WHERE c."name" = 'Rawalpindi'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('D Ground'), ('Madina Town'), ('Eden Gardens'), ('Gulberg'), ('Satellite Town'), ('Millat Town'), ('Mansoorabad'), ('Wadi-e-Sitara'), ('Bilal Town'), ('Jaranwala Road'), ('Eden Executive')) AS v("name")
WHERE c."name" = 'Faisalabad'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Gulgasht Colony'), ('Bosan Road'), ('Shah Rukn-e-Alam Colony'), ('DHA Multan'), ('Multan Cantt'), ('Hussain Agahi'), ('Sher Shah Road'), ('Masoom Shah Colony'), ('Basti Malook'), ('Vehari Chowk')) AS v("name")
WHERE c."name" = 'Multan'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Hayatabad'), ('University Town'), ('Peshawar Cantt'), ('Saddar Bazaar'), ('Gulbahar'), ('Ring Road'), ('Kohat Road'), ('Dalazak Road'), ('Tehkal'), ('Palosi'), ('Warsak Road'), ('Bacha Khan Chowk')) AS v("name")
WHERE c."name" = 'Peshawar'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Jinnah Town'), ('Satellite Town'), ('Quetta Cantt'), ('Hazara Town'), ('Sariab Road'), ('Joint Road'), ('Brewery Road'), ('Pashtunabad'), ('Meezan Chowk'), ('Airport Road')) AS v("name")
WHERE c."name" = 'Quetta'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Latifabad'), ('Qasimabad'), ('Saddar'), ('Cantt'), ('Thandi Sarak'), ('Phuleli'), ('Berani Para'), ('Hala Naka'), ('Nasim Nagar')) AS v("name")
WHERE c."name" = 'Hyderabad'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Model City'), ('Hajipura'), ('Kashmir Road'), ('Fatehgarh'), ('Ugoki'), ('Rangpura')) AS v("name")
WHERE c."name" = 'Sialkot'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Satellite Town'), ('Cantt'), ('University Road'), ('Stadium Road'), ('Farooq Colony')) AS v("name")
WHERE c."name" = 'Sargodha'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Satellite Town'), ('Cantt'), ('Baghdad-ul-Jadeed'), ('Yazman Road'), ('DHA Bahawalpur')) AS v("name")
WHERE c."name" = 'Bahawalpur'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Military Road'), ('Shikarpur Road'), ('Barrage Colony'), ('New Pind'), ('Minara Road')) AS v("name")
WHERE c."name" = 'Sukkur'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Jinnahabad'), ('Cantt'), ('Mandian'), ('Supply'), ('Murree Road'), ('Nawanshehr')) AS v("name")
WHERE c."name" = 'Abbottabad'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Sheikh Maltoon Town'), ('Cantt'), ('Nowshera Road'), ('Bagh-e-Iram')) AS v("name")
WHERE c."name" = 'Mardan'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Saidu Sharif'), ('Kanju'), ('Barikot'), ('Mingora City')) AS v("name")
WHERE c."name" = 'Mingora'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Api'), ('Jalalabad'), ('Upper Adda'), ('Dhirkot')) AS v("name")
WHERE c."name" = 'Muzaffarabad'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Jutial'), ('Cantt'), ('Farah Town'), ('Bunji')) AS v("name")
WHERE c."name" = 'Gilgit'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Marine Drive'), ('Pishukan'), ('New Gwadar Town')) AS v("name")
WHERE c."name" = 'Gwadar'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Turbat City'), ('Buleda'), ('Aabsar')) AS v("name")
WHERE c."name" = 'Turbat'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Mirpur City'), ('Dadyal'), ('Chakswari')) AS v("name")
WHERE c."name" = 'Mirpur'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Topan Wala'), ('Lagari Gate')) AS v("name")
WHERE c."name" = 'Dera Ismail Khan'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Khosa Colony'), ('Gaddi')) AS v("name")
WHERE c."name" = 'Dera Ghazi Khan'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Satellite Town'), ('Yaqoob Shah Colony'), ('18 Hazari')) AS v("name")
WHERE c."name" = 'Jhang'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Satellite Town'), ('Cantt'), ('Model Town')) AS v("name")
WHERE c."name" = 'Rahim Yar Khan'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Model City'), ('Jalalpur Jattan')) AS v("name")
WHERE c."name" = 'Gujrat'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Khudian'), ('Mehmoodabad')) AS v("name")
WHERE c."name" = 'Kasur'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Kohat City'), ('Lachi')) AS v("name")
WHERE c."name" = 'Kohat'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Bannu City'), ('Domel')) AS v("name")
WHERE c."name" = 'Bannu'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Khuzdar City'), ('Gresha')) AS v("name")
WHERE c."name" = 'Khuzdar'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Satellite Town'), ('Depalpur')) AS v("name")
WHERE c."name" = 'Okara'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Satellite Town'), ('Cantt'), ('High Street')) AS v("name")
WHERE c."name" = 'Sahiwal'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Chakwal City'), ('Talagang'), ('Kallar Kahar')) AS v("name")
WHERE c."name" = 'Chakwal'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Cantt'), ('Model City'), ('Dina')) AS v("name")
WHERE c."name" = 'Jhelum'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Satellite Town'), ('Cantt'), ('Murree Road')) AS v("name")
WHERE c."name" = 'Sheikhupura'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Larkana City'), ('Ratodero'), ('Naseerabad')) AS v("name")
WHERE c."name" = 'Larkana'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Nawabshah City'), ('Sakrand')) AS v("name")
WHERE c."name" = 'Shaheed Benazirabad'
ON CONFLICT ("city_id","name") DO NOTHING;
--> statement-breakpoint
INSERT INTO "areas" ("city_id","name","active","company_id","branch_id")
SELECT c."id", v."name", true, c."company_id", c."branch_id" FROM "cities" c, (VALUES ('Mirpur Khas City'), ('Satellite Town')) AS v("name")
WHERE c."name" = 'Mirpur Khas'
ON CONFLICT ("city_id","name") DO NOTHING;
