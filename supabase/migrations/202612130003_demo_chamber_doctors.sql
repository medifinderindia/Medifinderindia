-- Optional seed data for Demo Chamber Doctors so Doctor Consult works immediately on live Supabase.
-- Idempotent: safe to re-run without creating duplicate rows.

insert into public.doctors (
  id, full_name, qualification, specialty, experience_years, registration_no, languages, about, is_active, admin_verified
) values
  (
    '11111111-1111-4111-8111-111111111101',
    'Dr. Anirban Sen',
    'MBBS, MD (General Medicine)',
    'General Physician',
    14,
    'WBMC-64821',
    array['Bengali','English','Hindi'],
    'Senior General Physician specializing in fever, diabetes, hypertension, thyroid, and preventive family care.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111102',
    'Dr. Sohini Chatterjee',
    'MBBS, DCH, MD (Pediatrics)',
    'Pediatrician',
    11,
    'WBMC-71209',
    array['Bengali','English'],
    'Child & newborn care specialist for vaccinations, pediatric nutrition, allergies, and seasonal infections.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111103',
    'Dr. Debashish Roy',
    'MBBS, MD, DM (Cardiology)',
    'Cardiologist',
    16,
    'WBMC-58932',
    array['Bengali','English','Hindi'],
    'Consultant Cardiologist for ECG evaluation, chest pain, blood pressure management, and cardiac checkups.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111104',
    'Dr. Mousumi Banerjee',
    'MBBS, MS (Obstetrics & Gynaecology)',
    'Gynecologist',
    13,
    'WBMC-66340',
    array['Bengali','English','Hindi'],
    'Antenatal care, PCOS management, women wellness checkups, and high-risk pregnancy consultation.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111105',
    'Dr. Rwitam Mukherjee',
    'MBBS, DDVL (Dermatology)',
    'Dermatologist',
    9,
    'WBMC-74815',
    array['Bengali','English','Hindi'],
    'Skin, hair fall, acne, eczema, fungal allergy, and clinical dermatology specialist.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111106',
    'Dr. Kaushik Chakraborty',
    'MBBS, MS (Orthopedics)',
    'Orthopedic',
    12,
    'WBMC-68112',
    array['Bengali','English','Hindi'],
    'Joint pain, arthritis, fracture follow-up, spine stiffness, and sports injury rehabilitation.',
    true, true
  )
on conflict (id) do nothing;

insert into public.chambers (
  id, name, address, landmark, city, district, state, pincode, lat, lng, is_active
) values
  (
    '22222222-2222-4222-8222-222222222201',
    'MediCare Polyclinic & Chamber',
    'Station Road, Near Bus Stand',
    'Opp. District Library',
    'Gangarampur',
    'Dakshin Dinajpur',
    'West Bengal',
    '733124',
    25.4015, 88.5289, true
  ),
  (
    '22222222-2222-4222-8222-222222222202',
    'Shishu Sadan Children Chamber',
    'Hospital More, Kalitola',
    'Beside LifeCare Medical',
    'Balurghat',
    'Dakshin Dinajpur',
    'West Bengal',
    '733101',
    25.2216, 88.7745, true
  ),
  (
    '22222222-2222-4222-8222-222222222203',
    'Hridoy Heart & Diagnostic Clinic',
    'Rathbari More, NH-34',
    'Near Central Bank',
    'Malda',
    'Malda',
    'West Bengal',
    '732101',
    25.0108, 88.1411, true
  ),
  (
    '22222222-2222-4222-8222-222222222204',
    'Matri Care Medical Chamber',
    'College Para, Main Road',
    'Near Women College Gate',
    'Raiganj',
    'Uttar Dinajpur',
    'West Bengal',
    '733134',
    25.6164, 88.1256, true
  ),
  (
    '22222222-2222-4222-8222-222222222205',
    'DermaGlow Skin & Hair Chamber',
    'Buniadpur Bazar, Ward 4',
    'Above Apollo Pharmacy',
    'Buniadpur',
    'Dakshin Dinajpur',
    'West Bengal',
    '733121',
    25.3882, 88.3932, true
  ),
  (
    '22222222-2222-4222-8222-222222222206',
    'OrthoCare Bone & Joint Center',
    'Naya Bazar, Chamber Complex',
    'Near Municipality Office',
    'Gangarampur',
    'Dakshin Dinajpur',
    'West Bengal',
    '733124',
    25.4051, 88.5322, true
  )
on conflict (id) do nothing;

insert into public.doctor_schedules (
  id, doctor_id, chamber_id, day_of_week, session_label, start_time, end_time, slot_minutes, max_tokens, consultation_fee, platform_fee, allow_online_pay, allow_pay_at_chamber, follow_up_note, is_active
) values
  ('33333333-3333-4333-8333-333333333101', '11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222201', 0, 'Morning', '09:30', '13:00', 15, 14, 350, 15, true, true, 'Free follow-up within 5 days', true),
  ('33333333-3333-4333-8333-333333333102', '11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222201', 1, 'Morning', '09:30', '13:00', 15, 14, 350, 15, true, true, 'Free follow-up within 5 days', true),
  ('33333333-3333-4333-8333-333333333103', '11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222201', 2, 'Evening', '17:30', '20:30', 15, 12, 350, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333104', '11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222201', 4, 'Morning', '09:30', '13:00', 15, 14, 350, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333105', '11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222201', 6, 'Evening', '17:30', '20:30', 15, 12, 350, 15, true, true, null, true),

  ('33333333-3333-4333-8333-333333333201', '11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222202', 0, 'Evening', '16:30', '19:30', 15, 12, 400, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333202', '11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222202', 1, 'Evening', '17:00', '20:00', 15, 12, 400, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333203', '11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222202', 3, 'Morning', '10:00', '13:00', 15, 12, 400, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333204', '11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222202', 5, 'Morning', '10:00', '13:00', 15, 12, 400, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333205', '11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222202', 6, 'Morning', '10:00', '13:30', 15, 14, 400, 15, true, true, null, true),

  ('33333333-3333-4333-8333-333333333301', '11111111-1111-4111-8111-111111111103', '22222222-2222-4222-8222-222222222203', 0, 'Morning', '10:00', '13:00', 20, 9, 600, 20, true, true, null, true),
  ('33333333-3333-4333-8333-333333333302', '11111111-1111-4111-8111-111111111103', '22222222-2222-4222-8222-222222222203', 2, 'Morning', '10:00', '13:00', 20, 9, 600, 20, true, true, null, true),
  ('33333333-3333-4333-8333-333333333303', '11111111-1111-4111-8111-111111111103', '22222222-2222-4222-8222-222222222203', 4, 'Evening', '17:00', '20:00', 20, 9, 600, 20, true, true, null, true),
  ('33333333-3333-4333-8333-333333333304', '11111111-1111-4111-8111-111111111103', '22222222-2222-4222-8222-222222222203', 6, 'Afternoon', '14:00', '17:00', 20, 9, 600, 20, true, true, null, true),

  ('33333333-3333-4333-8333-333333333401', '11111111-1111-4111-8111-111111111104', '22222222-2222-4222-8222-222222222204', 0, 'Morning', '10:30', '13:30', 15, 12, 500, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333402', '11111111-1111-4111-8111-111111111104', '22222222-2222-4222-8222-222222222204', 1, 'Afternoon', '14:30', '17:30', 15, 12, 500, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333403', '11111111-1111-4111-8111-111111111104', '22222222-2222-4222-8222-222222222204', 3, 'Evening', '17:00', '20:00', 15, 12, 500, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333404', '11111111-1111-4111-8111-111111111104', '22222222-2222-4222-8222-222222222204', 5, 'Evening', '17:00', '20:00', 15, 12, 500, 15, true, true, null, true),

  ('33333333-3333-4333-8333-333333333501', '11111111-1111-4111-8111-111111111105', '22222222-2222-4222-8222-222222222205', 0, 'Afternoon', '15:00', '18:00', 15, 12, 400, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333502', '11111111-1111-4111-8111-111111111105', '22222222-2222-4222-8222-222222222205', 2, 'Evening', '17:30', '20:30', 15, 12, 400, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333503', '11111111-1111-4111-8111-111111111105', '22222222-2222-4222-8222-222222222205', 5, 'Afternoon', '15:00', '18:00', 15, 12, 400, 15, true, true, null, true),

  ('33333333-3333-4333-8333-333333333601', '11111111-1111-4111-8111-111111111106', '22222222-2222-4222-8222-222222222206', 0, 'Evening', '18:00', '21:00', 15, 12, 450, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333602', '11111111-1111-4111-8111-111111111106', '22222222-2222-4222-8222-222222222206', 1, 'Evening', '18:00', '21:00', 15, 12, 450, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333603', '11111111-1111-4111-8111-111111111106', '22222222-2222-4222-8222-222222222206', 3, 'Evening', '18:00', '21:00', 15, 12, 450, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333604', '11111111-1111-4111-8111-111111111106', '22222222-2222-4222-8222-222222222206', 4, 'Evening', '18:00', '21:00', 15, 12, 450, 15, true, true, null, true),
  ('33333333-3333-4333-8333-333333333605', '11111111-1111-4111-8111-111111111106', '22222222-2222-4222-8222-222222222206', 6, 'Morning', '09:30', '12:30', 15, 12, 450, 15, true, true, null, true)
on conflict (id) do nothing;


insert into public.doctors (
  id, full_name, qualification, specialty, experience_years, registration_no, languages, about, is_active, admin_verified
) values
  (
    '11111111-1111-4111-8111-111111111107',
    'Dr. Subhankar Saha',
    'MBBS, MS (ENT & Head-Neck)',
    'ENT',
    10,
    'WBMC-70452',
    array['Bengali','English','Hindi'],
    'Ear infection, sinusitis, tonsil issues, hearing test, vertigo, and voice clinic specialist.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111108',
    'Dr. Rituparna Ghosh',
    'BDS, MDS (Dental Surgery)',
    'Dentist',
    8,
    'WBDC-18394',
    array['Bengali','English'],
    'Root canal, painless tooth extraction, scaling, braces consultation, and pediatric dentistry.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111109',
    'Dr. Tapan Kumar Mondal',
    'MBBS, DFM (Family Medicine)',
    'General Physician',
    19,
    'WBMC-52108',
    array['Bengali','Hindi','English'],
    'Trusted family doctor for daily fever, BP/sugar follow-up, gastric issues, and geriatric care.',
    true, true
  ),
  (
    '11111111-1111-4111-8111-111111111110',
    'Dr. Arindam Bose',
    'MBBS, MS (General Surgery)',
    'General Physician',
    15,
    'WBMC-61984',
    array['Bengali','English','Hindi'],
    'General consultation, minor dressing, post-surgery checkups, gallstone, and hernia opinion.',
    true, true
  )
on conflict (id) do nothing;

insert into public.chambers (
  id, name, address, landmark, city, district, state, pincode, lat, lng, is_active
) values
  (
    '22222222-2222-4222-8222-222222222207',
    'Swastha ENT & Hearing Clinic',
    'Bansihari Road, Hospital Square',
    'Near Red Cross Pharmacy',
    'Gangarampur',
    'Dakshin Dinajpur',
    'West Bengal',
    '733124',
    25.3982, 88.5261, true
  ),
  (
    '22222222-2222-4222-8222-222222222208',
    'SmileCraft Dental Chamber',
    'Rabindra Sarani, Netaji More',
    'Beside SBI Branch',
    'Balurghat',
    'Dakshin Dinajpur',
    'West Bengal',
    '733101',
    25.2254, 88.7791, true
  ),
  (
    '22222222-2222-4222-8222-222222222209',
    'Jeevan Jyoti Health Chamber',
    'Buniadpur More, Main Market',
    'Near State Bus Terminus',
    'Buniadpur',
    'Dakshin Dinajpur',
    'West Bengal',
    '733121',
    25.3901, 88.3958, true
  ),
  (
    '22222222-2222-4222-8222-222222222210',
    'Arogya Seva Polyclinic',
    'Kaldighi More, College Road',
    'Near Kaldighi Park',
    'Gangarampur',
    'Dakshin Dinajpur',
    'West Bengal',
    '733124',
    25.4112, 88.5349, true
  )
on conflict (id) do nothing;

insert into public.doctor_schedules (
  id, doctor_id, chamber_id, day_of_week, session_label, start_time, end_time, slot_minutes, max_tokens, consultation_fee, platform_fee, allow_online_pay, allow_pay_at_chamber, is_active
) values
  ('33333333-3333-4333-8333-333333333701', '11111111-1111-4111-8111-111111111107', '22222222-2222-4222-8222-222222222207', 0, 'Morning', '10:00', '12:30', 15, 10, 400, 15, true, true, true),
  ('33333333-3333-4333-8333-333333333702', '11111111-1111-4111-8111-111111111107', '22222222-2222-4222-8222-222222222207', 2, 'Morning', '10:00', '13:00', 15, 12, 400, 15, true, true, true),
  ('33333333-3333-4333-8333-333333333703', '11111111-1111-4111-8111-111111111107', '22222222-2222-4222-8222-222222222207', 4, 'Afternoon', '15:00', '18:00', 15, 12, 400, 15, true, true, true),
  ('33333333-3333-4333-8333-333333333704', '11111111-1111-4111-8111-111111111107', '22222222-2222-4222-8222-222222222207', 5, 'Evening', '17:30', '20:30', 15, 12, 400, 15, true, true, true),

  ('33333333-3333-4333-8333-333333333801', '11111111-1111-4111-8111-111111111108', '22222222-2222-4222-8222-222222222208', 1, 'Morning', '10:30', '13:30', 20, 9, 300, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333802', '11111111-1111-4111-8111-111111111108', '22222222-2222-4222-8222-222222222208', 2, 'Afternoon', '15:30', '18:30', 20, 9, 300, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333803', '11111111-1111-4111-8111-111111111108', '22222222-2222-4222-8222-222222222208', 4, 'Morning', '10:30', '13:30', 20, 9, 300, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333804', '11111111-1111-4111-8111-111111111108', '22222222-2222-4222-8222-222222222208', 6, 'Evening', '17:00', '20:00', 20, 9, 300, 10, true, true, true),

  ('33333333-3333-4333-8333-333333333901', '11111111-1111-4111-8111-111111111109', '22222222-2222-4222-8222-222222222209', 0, 'Evening', '17:00', '20:00', 15, 12, 250, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333902', '11111111-1111-4111-8111-111111111109', '22222222-2222-4222-8222-222222222209', 1, 'Afternoon', '15:00', '18:00', 15, 12, 250, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333903', '11111111-1111-4111-8111-111111111109', '22222222-2222-4222-8222-222222222209', 3, 'Morning', '09:00', '12:30', 15, 14, 250, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333904', '11111111-1111-4111-8111-111111111109', '22222222-2222-4222-8222-222222222209', 5, 'Morning', '09:00', '12:30', 15, 14, 250, 10, true, true, true),
  ('33333333-3333-4333-8333-333333333905', '11111111-1111-4111-8111-111111111109', '22222222-2222-4222-8222-222222222209', 6, 'Afternoon', '15:00', '18:00', 15, 12, 250, 10, true, true, true),

  ('33333333-3333-4333-8333-333333333951', '11111111-1111-4111-8111-111111111110', '22222222-2222-4222-8222-222222222210', 2, 'Morning', '09:30', '12:30', 15, 12, 350, 15, true, true, true),
  ('33333333-3333-4333-8333-333333333952', '11111111-1111-4111-8111-111111111110', '22222222-2222-4222-8222-222222222210', 3, 'Afternoon', '15:30', '18:30', 15, 12, 350, 15, true, true, true),
  ('33333333-3333-4333-8333-333333333953', '11111111-1111-4111-8111-111111111110', '22222222-2222-4222-8222-222222222210', 4, 'Morning', '09:30', '12:30', 15, 12, 350, 15, true, true, true),
  ('33333333-3333-4333-8333-333333333954', '11111111-1111-4111-8111-111111111110', '22222222-2222-4222-8222-222222222210', 5, 'Evening', '17:30', '20:30', 15, 12, 350, 15, true, true, true)
on conflict (id) do nothing;
